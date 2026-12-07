import { shouldOpenSetupOnInstall } from "../onboarding/onboarding-install.js";
import { COURSE_DATA_CONSENT_KEY, COURSE_DATA_CONSENT_VALUE, hasCourseDataConsent } from "./course-data-consent.js";
import { absoluteItemBankTabUrls, executeItemBankInPage } from "./item-bank-executor.js";
import { itemBankCredentialFromRequest, itemBankLaunchFromCourseTabs, itemBankPermissionOrigins, usableItemBankCredential } from "./item-bank-credential.js";
import { itemBankApiOriginForFrame, itemBankFrameIds } from "./item-bank-frames.js";
import { executeQuizBankDrawInPage } from "./quiz-bank-draw-executor.js";
import { completeQuizItemPayloadReason } from "./quiz-item-payload.js";
import { itemBankMediaFindings } from "./item-bank-guard.js";
import { canClaimCourseConnectionIntent, canCompleteCourseConnectionIntent, normalizeCourseConnectionUrl, validCourseConnectionIntent } from "./course-connection-intent.js";
import { MAX_FILE_TEXT_BYTES, canvasCourseFileDownloadUrl, canvasFileTextContentTypeSupported, executeCanvasCourseFileTextInPage } from "./canvas-file-content.js";
import { CANVAS_FILE_SIGNALS_OPERATION_KEY, CANVAS_FILE_SIGNALS_SCHEMA, CANVAS_FILE_SIGNALS_TOOL_NAME, canvasCourseFileSignals, canvasFileSignalsContentTypeSupported } from "./canvas-file-signals.js";
import { canvasUploadFolderId, canvasUploadUrlShape, executeCanvasCourseFileTransferInPage, executeCanvasUploadInitIsolated } from "./canvas-file-transfer.js";
import { canvasNewQuizHotSpotVerification, executeCanvasHotSpotMediaInitIsolated, executeCanvasNewQuizHotSpotInPage, unsignedHotSpotImageUrl } from "./canvas-new-quiz-hot-spot.js";
import { CANVAS_CONVERSATION_PRIVATE_SCHEMA, PRIVATE_CANVAS_CONVERSATION_OPERATION, PRIVATE_CANVAS_CONVERSATION_TOOL, canvasConversationOperationMatches, executeCanvasConversationInPage, normalizeCanvasConversationPrivatePayload } from "./canvas-conversations.js";
import { LIVE_AXE_SCHEMA, runLiveAxeOnPage } from "./canvas-live-axe.js";
import { problemCopy, problemText } from "./bridge-problem-copy.js";
import { bridgeWriteFailureCode, canvasWriteOutcomeUncertain } from "./canvas-write-outcome.js";
import { canvasOperationAdmission, canvasReviewedUploadKind, canvasReviewedUploadPath } from "../generated/canvas-operation-admission.js";
import { CANVAS_MULTI_CONTEXT_REFUSAL, canvasSemanticContextInputState, canvasSemanticCourseCollectionArguments, canvasSemanticCourseCollectionState, canvasSemanticObjectContext, canvasSemanticObjectVersion, canvasSemanticResolutionProblem, canvasSemanticResolvedCourseId, canvasSemanticSeriesInput, canvasSemanticVersionState } from "../generated/canvas-semantic-target.js";
import { evaluateBrowserReadback, evaluatePageRevert, planBrowserReadback, planCanvasRecoveryDescriptor, readbackPreImage, supportsReadbackPreImage } from "./verification.js";
import { canvasOperationReadbackInputProblem, evaluateCanvasOperationProgress, evaluateCanvasOperationReadback, isCanvasOperationReadback, planCanvasOperationReadback } from "./canvas-operation-readback.js";
import { executeMoodleDraftSessionInPage, executeMoodleDraftUploadInPage, executeMoodleInPage } from "./moodle-executor.js";
import { executeMoodleForumActivitySummaryInPage } from "./moodle-forum-activity-summary-read.js";
import { executeMoodleForumPostInPage } from "./moodle-forum-post-executor.js";
import { executeMoodleForumReadInPage } from "./moodle-forum-read.js";
import { executeMoodleGlossaryWikiInPage } from "./moodle-glossary-wiki-executor.js";
import { executeMoodleCourseGroupsInPage } from "./moodle-groups-read.js";
import { executeMoodleGroupsLifecycleInPage } from "./moodle-groups-executor.js";
import { executeMoodleCourseParticipantsInPage, executeMoodleEnrolmentMethodsInPage, executeMoodleParticipantEnrolmentInPage } from "./moodle-participants-read.js";
import { executeMoodleEnrolmentCandidateInPage, executeMoodleEnrolmentInPage } from "./moodle-enrolment-executor.js";
import { executeMoodleCourseSettingsInPage } from "./moodle-course-settings-executor.js";
import { executeMoodleCalendarInPage } from "./moodle-calendar-executor.js";
import { executeMoodleCompletionInPage } from "./moodle-completion-executor.js";
import { executeMoodleRestrictionsInPage } from "./moodle-restrictions-executor.js";
import { executeMoodleGradebookInPage } from "./moodle-gradebook-executor.js";
import { executeMoodleGradeReportSummaryInPage, executeMoodleLearnerGradeReportInPage } from "./moodle-grade-report-read.js";
import { executeMoodleCourseReportReadInPage } from "./moodle-reports-read.js";
import { executeMoodleSiteInventoryReadInPage } from "./moodle-site-inventory-read.js";
import { executeMoodleScormInPage } from "./moodle-scorm-executor.js";
import { executeMoodleH5pInPage } from "./moodle-h5p-executor.js";
import { executeMoodleScormAttemptSummaryInPage, executeMoodleScormLearnerReportInPage } from "./moodle-scorm-report-read.js";
import { executeMoodleAssignmentSubmissionSummaryInPage } from "./moodle-learner-submission-read.js";
import { executeMoodleAssignmentFeedbackInPage, executeMoodleAssignmentSubmissionInPage } from "./moodle-assignment-submission-read.js";
import { executeCanvasClassicQuizSubmissionSummaryInPage } from "./canvas-classic-quiz-submission-read.js";
import { executeCanvasCourseSummaryInPage } from "./canvas-course-summary-read.js";
import { executeMoodleActivityContentReadInPage } from "./moodle-activity-content-read.js";
import { executeMoodleActivityContentInPage } from "./moodle-activity-content-executor.js";
import { executeMoodleQuizAttemptSummaryInPage } from "./moodle-quiz-attempt-summary-read.js";
import { executeMoodleQuizAttemptInPage, executeMoodleQuizManualGradingQueueInPage, executeMoodleQuizRegradeReportInPage } from "./moodle-quiz-attempt-detail-read.js";
import { executeMoodleQuestionBankImpactScopeInPage } from "./moodle-question-impact-read.js";
import { executeMoodleLessonPageInPage, executeMoodleLessonPageListInPage } from "./moodle-lesson-read.js";
import { executeMoodleLessonPageWriteInPage } from "./moodle-lesson-executor.js";
import { executeMoodleQbankInPage } from "./moodle-qbank-executor.js";
import { executeMoodleQuizStructureInPage } from "./moodle-quiz-structure-executor.js";
import { executeMoodleActivityLifecycleInPage } from "./moodle-activity-lifecycle-executor.js";
import { executeMoodleSectionInPage } from "./moodle-section-executor.js";
import { executeMoodleQbankQuestionInPage } from "./moodle-qbank-question-executor.js";
import { executeMoodleWorkshopInPage } from "./moodle-workshop-executor.js";
import { executeMoodleLtiInPage } from "./moodle-lti-executor.js";
import { executeMoodleBigBlueButtonInPage } from "./moodle-bbb-executor.js";
import { executeMoodleSubsectionInPage } from "./moodle-subsection-executor.js";
import { executeMoodleBackupInPage } from "./moodle-backup-executor.js";
import { collectMoodleCourseParticipantRoster } from "./moodle-privacy.js";
import { EDIT_PERMISSION_SCHEMA, EDIT_POLICY_SELECTION_LIMIT, categoriesForBinding, changedFields, createEditPermission, defaultEditCategoryIds, destructiveCategoryIds, guardedItemBankUpdate, migrateLegacyEditPermission, validEditPermission, wholeBodyEditRefusal } from "./edit-policy.js";
import { BridgeMaintenanceError, createBridgeMaintenance } from "./bridge-maintenance.js";
import { MAX_BRIDGE_MESSAGE_BYTES, serializeBridgeResult } from "./bridge-transport.js";
import { canvasProtectedRoster, protectLocalRequest, sourceProtectedRoster } from "./protected-request.js";
import { MAX_RENDER_CHECK_SOURCE_CHARS, RENDER_CHECK_MESSAGE_TYPE, RENDER_CHECK_SCHEMA, renderCheckField } from "../render-check/render-check.js";
import { PRIVATE_BRIDGE_OPERATION_CONTRACTS, bridgeCatalogCompatibilityContract, browserCatalogCompatibilityContract, canvasApiCompatibilityContract, fetchBoundedCatalogText, parseBrowserCatalogText, parseCanvasApiCatalogText, privateBridgeCompatibilityContract, stableJson } from "./catalog-compatibility.js";
import { clearReviewApprovalPresence, clearReviewLearnerNames, handleReviewApprovalMessage, handleReviewLearnerNamesMessage, installReviewApproval, parseReviewApprovalPresence, parseReviewLearnerNames, storeReviewApprovalPresence, storeReviewLearnerNames } from "./review-approval.js";
import { holdAnchorTab, releaseAnchorTab, wakeAnchorTab } from "./anchor-tab.js";
import { moodleFiveOnlyOperation, moodleSiteVersion, moodleVersionRefusal } from "./course-site-version.js";

const PORT = 32147;
const BRIDGE_PATH = "/morrow-bridge/v1";
const PROTOCOL_VERSION = 1;
const RUNTIME_REVISION = "1.0.0-rc.2";
const CHROME_EXTENSION_VERSION = /^\d{1,5}(\.\d{1,5}){0,3}$/;
// Session key owned by review-approval.js: a stored presence means a review approval page flow
// is active. Read here so a Store update never reloads through it; the module owns the writes.
const REVIEW_APPROVAL_PRESENCE_SESSION_KEY = "morrowReviewApprovalPresence";

/**
 * Validates a Chrome extension version, such as "1.0.134". Returns the normalized version, or
 * null when the value is missing or malformed. Exported for tests.
 */
export function parseExtensionVersion(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return CHROME_EXTENSION_VERSION.test(normalized) ? normalized : null;
}

/**
 * This Bridge's own manifest version, the per-release build identity the handshake proves.
 * Returns null when the manifest is unreadable, in which case the handshake carries no
 * version report and a Morrow that enforces one refuses the connection.
 */
export function extensionVersion() {
  try {
    return parseExtensionVersion(chrome?.runtime?.getManifest?.()?.version);
  } catch {
    return null;
  }
}

/**
 * The version identity this Bridge sends in its handshake and pairing requests. Exported
 * for tests.
 */
export function bridgeHandshakeVersions() {
  const reported = extensionVersion();
  return reported
    ? { runtimeRevision: RUNTIME_REVISION, extensionVersion: reported }
    : { runtimeRevision: RUNTIME_REVISION };
}

/**
 * Whether a closed Bridge connection means a stale build, which a reload fixes, rather than
 * an authentication or ownership problem. Exported for tests.
 */
export function isBridgeVersionMismatchClose(code, reason) {
  if (code === 4403 && (reason === "bridge_version_mismatch" || reason === "bridge_bindings_digest_mismatch")) return true;
  return code === 4406 && typeof reason === "string"
    && (reason === "bridge_protocol_mismatch" || reason.startsWith("bridge_protocol_mismatch:"));
}

/**
 * Whether the extension's own operation state proves a Store update reload is safe: no pending
 * review, no approval page flow, no in-flight Bridge command (which covers a browser POST),
 * no queued write, no pending private answer, and no handshake in flight. Every input must
 * prove the idle case exactly; anything unknown or busy blocks the reload. Exported for tests.
 */
export function updateReloadQuiescent(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return false;
  return snapshot.reviewsWaiting === 0
    && snapshot.reviewCount === 0
    && snapshot.inFlightCommands === 0
    && snapshot.queuedWrites === 0
    && snapshot.privateChatPending === false
    && snapshot.approvalPresence === false
    && snapshot.handshakeInFlight === false;
}
const ITEM_BANK_CREDENTIAL_WAIT_MS = 45_000;
const DISCOVERY_PAGE_LIMIT = 100;
const USED_EFFECT_RECEIPT_LIMIT = 2_000;
const DISCOVERY_TTL_MS = 5 * 60 * 1_000;
const DISCOVERY_NEXT_MAX_BYTES = 4 * 1024;
const MAX_PRIVATE_FILE_BYTES = 1024 * 1024;
const MAX_PRIVATE_FILE_BASE64_BYTES = 4 * Math.ceil(MAX_PRIVATE_FILE_BYTES / 3);
const PAIRING_AUTHORITY_KEY = "pairingAuthority";
const PAIRING_AUTHORITY_SCHEMA = "morrow.bridge-pairing-authority.v1";
const PAIRING_RESPONSE_MAX_BYTES = 4 * 1024;
const PAIRING_RESPONSE_TIMEOUT_MS = 10_000;
const BRIDGE_HANDSHAKE_TIMEOUT_MS = 10_000;
const BRIDGE_RECONNECT_BASE_MS = 2_000;
const BRIDGE_RECONNECT_MAX_MS = 30_000;
// Chrome suspends an idle extension service worker and drops its timers with it. A paired Bridge
// keeps this alarm so a suspended worker is woken to reconnect after Morrow restarts. Chrome 116
// accepts one minute as the shortest period.
const BRIDGE_RECONNECT_ALARM = "morrow-bridge-reconnect";
const ACCOUNT_COURSE_REFRESH_ALARM = "morrow-account-courses";
const CANVAS_KEEP_WARM_ALARM = "morrow-canvas-keep-warm";
const CANVAS_KEEP_WARM_MINUTES = 10;
const CANVAS_LIST_CONTINUATIONS_KEY = "canvasListContinuations";
const CANVAS_LIST_CONTINUATION_SCHEMA = "morrow.canvas-list-continuation.v1";
const CANVAS_LIST_CONTINUATION_STATE_SCHEMA = "morrow.canvas-list-resume-state.v1";
const CANVAS_LIST_CONTINUATION_LIMIT = 128;
const CANVAS_LIST_CONTINUATION_TTL_MS = 5 * 60 * 1_000;
const FIRST_COURSE_READ_SCHEMA = "morrow.first-course-read.v1";

function boundedCommandDeadline(expiresAt, maximumMs) {
  const now = Date.now();
  return Number.isSafeInteger(expiresAt) && expiresAt > now
    ? Math.min(expiresAt, now + maximumMs)
    : null;
}

function commandDeadlineCurrent(deadline) {
  return Number.isSafeInteger(deadline) && deadline > Date.now();
}

// The private banks.build token is held only in this service worker. Canvas's
// own Item Banks client sends it to quiz-api after each LTI launch. Capturing
// that request binds the token to the exact tab, frame, API host, and private
// context UUID without exposing it to the local Bridge protocol or storage.
const itemBankCredentials = new Map();
const pendingItemBankLaunches = new Map();
const itemBankCredentialKey = (tabId, frameId) => `${tabId}:${frameId}`;
chrome.webRequest?.onBeforeSendHeaders?.addListener((details) => {
  const launch = pendingItemBankLaunches.get(details.tabId);
  const credential = itemBankCredentialFromRequest(details, launch);
  if (!credential || launch?.ambiguous === true) return;
  const key = itemBankCredentialKey(credential.tabId, credential.frameId);
  const prior = itemBankCredentials.get(key);
  if ((launch.credentialKey && launch.credentialKey !== key)
    || (prior && (prior.apiOrigin !== credential.apiOrigin || prior.contextUuid !== credential.contextUuid
      || prior.token !== credential.token || prior.authType !== credential.authType))) {
    launch.ambiguous = true;
    for (const [candidateKey, candidate] of itemBankCredentials) {
      if (candidate.tabId === details.tabId) itemBankCredentials.delete(candidateKey);
    }
    return;
  }
  launch.credentialKey = key;
  if (!prior) itemBankCredentials.set(key, credential);
}, { urls: ["https://*.instructure.com/api/banks*"] }, ["requestHeaders", "extraHeaders"]);
const PRIVATE_MOODLE_STAGED_CREATE_ARGUMENTS = Object.freeze(["course_id", "section_id", "name", "filename", "size_bytes", "sha256", "expected_digest"]);
const PRIVATE_MOODLE_STAGED_REPLACE_ARGUMENTS = Object.freeze(["course_id", "module_id", "filename", "size_bytes", "sha256", "expected_digest"]);
const PRIVATE_MOODLE_STAGED_FILE_OPERATIONS = Object.freeze([
  Object.freeze({ toolName: "moodle_create_resource_file", key: "moodle.form.course.modedit.resource.file.create.write.v1", argumentNames: PRIVATE_MOODLE_STAGED_CREATE_ARGUMENTS, attachmentMode: "single" }),
  Object.freeze({ toolName: "moodle_create_folder_file", key: "moodle.form.course.modedit.folder.file.create.write.v1", argumentNames: PRIVATE_MOODLE_STAGED_CREATE_ARGUMENTS, attachmentMode: "single" }),
  Object.freeze({ toolName: "moodle_create_imscp_package", key: "moodle.form.course.modedit.imscp.package.create.write.v1", argumentNames: PRIVATE_MOODLE_STAGED_CREATE_ARGUMENTS, attachmentMode: "single" }),
  Object.freeze({ toolName: "moodle_create_scorm_package", key: "moodle.form.course.modedit.scorm.package.create.write.v1", argumentNames: PRIVATE_MOODLE_STAGED_CREATE_ARGUMENTS, attachmentMode: "single" }),
  Object.freeze({ toolName: "moodle_replace_resource_file", key: "moodle.form.course.modedit.resource.file.replace.write.v1", argumentNames: PRIVATE_MOODLE_STAGED_REPLACE_ARGUMENTS, attachmentMode: "single" }),
  Object.freeze({ toolName: "moodle_replace_scorm_package", key: "moodle.form.course.modedit.scorm.package.replace.write.v1", argumentNames: PRIVATE_MOODLE_STAGED_REPLACE_ARGUMENTS, attachmentMode: "single" }),
  Object.freeze({ toolName: "moodle_replace_h5pactivity_package", key: "moodle.form.course.modedit.h5pactivity.package.replace.write.v1", argumentNames: PRIVATE_MOODLE_STAGED_REPLACE_ARGUMENTS, attachmentMode: "single" }),
  Object.freeze({ toolName: "moodle_add_folder_files", key: "moodle.form.course.modedit.folder.files.add.write.v1", argumentNames: Object.freeze(["course_id", "module_id", "folder_path", "files", "expected_digest"]), attachmentMode: "multiple" }),
  Object.freeze({ toolName: "moodle_create_h5pactivity", key: "moodle.form.course.modedit.h5pactivity.create.write.v1", argumentNames: PRIVATE_MOODLE_STAGED_CREATE_ARGUMENTS, attachmentMode: "single" }),
]);
const PRIVATE_CANVAS_COURSE_FILE_TOOL = "canvas_transfer_course_file";
const PRIVATE_CANVAS_COURSE_FILE_OPERATION_KEY = "canvas.private.course_file.transfer.v1";
const PRIVATE_CANVAS_COURSE_FILE_ARGUMENTS = ["course_id", "upload_tool", "upload_arguments", "filename", "size_bytes", "sha256", "content_type"];
const PRIVATE_CANVAS_COURSE_FILE_OPERATION = Object.freeze({
  key: PRIVATE_CANVAS_COURSE_FILE_OPERATION_KEY,
  toolName: PRIVATE_CANVAS_COURSE_FILE_TOOL,
  provider: "canvas",
  readOnly: false,
  service: "canvas_file_transfer",
  path: "/v1/courses/{course_id}/uploads",
});
const PRIVATE_CANVAS_HOT_SPOT_TOOL = "canvas_create_new_quiz_hot_spot";
const PRIVATE_CANVAS_HOT_SPOT_OPERATION_KEY = "canvas.private.new_quiz.hot_spot.create.v1";
const PRIVATE_CANVAS_HOT_SPOT_ARGUMENTS = [
  "course_id", "assignment_id", "item", "before_items_sha256", "payload_sha256",
  "filename", "size_bytes", "sha256", "content_type",
];
const PRIVATE_CANVAS_HOT_SPOT_CONTENT_TYPES = ["image/png", "image/jpeg", "image/gif"];
const PRIVATE_CANVAS_HOT_SPOT_OPERATION = Object.freeze({
  key: PRIVATE_CANVAS_HOT_SPOT_OPERATION_KEY,
  toolName: PRIVATE_CANVAS_HOT_SPOT_TOOL,
  provider: "canvas",
  readOnly: false,
  method: "POST",
  service: "canvas_new_quiz_hot_spot",
  path: "/quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items",
});
const PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL = "morrow_private_moodle_find_enrolment_candidate";
const PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION_KEY = "moodle.private.enrolment_candidate.find.v1";
const PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION = Object.freeze({
  key: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION_KEY,
  toolName: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL,
  provider: "moodle",
  readOnly: true,
  service: "moodle_private_enrolment_candidate",
  method: "GET",
  path: "/enrol/manual/manage.php",
  resource: "Private manual-enrolment candidate",
  summary: "Find one private Moodle enrolment candidate",
  description: "Internal Morrow read that returns only the numeric user ID for one exact native candidate match.",
  morrowPrivate: true,
});
const PRIVATE_CANVAS_CONVERSATION_OPERATION_RECORD = Object.freeze({
  key: PRIVATE_CANVAS_CONVERSATION_OPERATION,
  toolName: PRIVATE_CANVAS_CONVERSATION_TOOL,
  provider: "canvas",
  readOnly: false,
  service: "canvas_private_conversation",
  method: "POST",
  path: "/morrow/private/courses/{course_id}/conversations",
  resource: "Inbox",
  summary: "Send reviewed Canvas Inbox message",
  description: "Internal Morrow route for one reviewed Canvas Inbox conversation or reply.",
  morrowPrivate: true,
  inputSchema: Object.freeze({
    type: "object",
    properties: Object.freeze({ course_id: Object.freeze({ type: "string", pattern: "^[1-9][0-9]*$" }) }),
    required: Object.freeze(["course_id"]),
    additionalProperties: false,
  }),
});

function privateBridgeOperationContracts() {
  return [
    ...PRIVATE_MOODLE_STAGED_FILE_OPERATIONS.map((operation) => ({ kind: "moodle_staged_file", ...operation })),
    {
      kind: "canvas_private_operation", ...PRIVATE_CANVAS_COURSE_FILE_OPERATION,
      argumentNames: PRIVATE_CANVAS_COURSE_FILE_ARGUMENTS, attachmentMode: "single",
    },
    {
      kind: "canvas_private_operation", ...PRIVATE_CANVAS_HOT_SPOT_OPERATION,
      argumentNames: PRIVATE_CANVAS_HOT_SPOT_ARGUMENTS, attachmentMode: "single", contentTypes: PRIVATE_CANVAS_HOT_SPOT_CONTENT_TYPES,
    },
    {
      kind: "canvas_private_operation",
      key: PRIVATE_CANVAS_CONVERSATION_OPERATION_RECORD.key,
      toolName: PRIVATE_CANVAS_CONVERSATION_OPERATION_RECORD.toolName,
      provider: PRIVATE_CANVAS_CONVERSATION_OPERATION_RECORD.provider,
      readOnly: PRIVATE_CANVAS_CONVERSATION_OPERATION_RECORD.readOnly,
      method: PRIVATE_CANVAS_CONVERSATION_OPERATION_RECORD.method,
      service: PRIVATE_CANVAS_CONVERSATION_OPERATION_RECORD.service,
      path: PRIVATE_CANVAS_CONVERSATION_OPERATION_RECORD.path,
      argumentNames: ["course_id"],
      privatePayloadSchema: CANVAS_CONVERSATION_PRIVATE_SCHEMA,
    },
    {
      kind: "moodle_private_operation",
      key: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION.key,
      toolName: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION.toolName,
      provider: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION.provider,
      readOnly: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION.readOnly,
      method: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION.method,
      service: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION.service,
      path: PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION.path,
      argumentNames: ["course_id", "query"],
      resultSchema: "morrow.moodle-enrolment-candidate.private.v1",
    },
  ];
}
// The native course settings form. The format change is on the same form and
// in the same executor, because it reads and verifies the same protected
// course settings before it moves every section and activity.
const MOODLE_COURSE_SETTINGS_OPERATION_KEYS = new Set([
  "moodle.form.course.edit.settings.read.v1",
  "moodle.form.course.edit.settings.write.v1",
  "moodle.form.course.edit.format.write.v1",
]);
// Backup, restore, import and course copy. One executor holds all four because
// each is a multi-step native workflow over the same backup subsystem, and each
// step is dispatched once and read back before the next one is sent.
const MOODLE_BACKUP_OPERATION_KEYS = new Set([
  "moodle.form.backup.restorefile.index.read.v1",
  "moodle.ajax.core_backup.async_progress.backup.read.v1",
  "moodle.ajax.core_backup.async_progress.restore.read.v1",
  "moodle.form.backup.backup.course.write.v1",
  "moodle.form.backup.restore.course.write.v1",
  "moodle.form.backup.import.course.write.v1",
  "moodle.form.backup.copy.course.write.v1",
]);
// Activity completion and course completion. Both live in the same executor
// because both establish the same enrolled-participant count before a change
// and both refuse a native form whose completion settings Moodle has locked.
const MOODLE_COMPLETION_OPERATION_KEYS = new Set([
  "moodle.form.course.modedit.completion.read.v1",
  "moodle.form.course.modedit.completion.write.v1",
  "moodle.form.course.completion.read.v1",
  "moodle.form.course.completion.write.v1",
]);
// Access restrictions. One executor serves the activity form and the section
// form, because both keep the restriction tree in the same single native
// control and both replace the complete tree in one POST.
const MOODLE_RESTRICTIONS_OPERATION_KEYS = new Set([
  "moodle.form.course.modedit.restrictions.read.v1",
  "moodle.form.course.modedit.restrictions.write.v1",
  "moodle.form.course.editsection.restrictions.read.v1",
  "moodle.form.course.editsection.restrictions.write.v1",
]);
const MOODLE_GRADEBOOK_OPERATION_KEYS = new Set([
  "moodle.form.grade.tree.index.read.v1",
  "moodle.form.grade.tree.category.read.v1",
  "moodle.form.grade.tree.category.write.v1",
  "moodle.form.grade.tree.category.settings.write.v1",
  "moodle.form.grade.tree.item.read.v1",
  "moodle.form.grade.tree.item.write.v1",
  "moodle.form.grade.tree.item.settings.write.v1",
  "moodle.form.grade.scale.index.read.v1",
  "moodle.form.grade.outcome.index.read.v1",
  "moodle.form.grade.settings.index.read.v1",
]);
const MOODLE_SCORM_WRITE_OPERATIONS = new Map([
  ["moodle.form.course.modedit.scorm.write.v1", "moodle_update_scorm"],
  ["moodle.form.course.modedit.scorm.package.replace.write.v1", "moodle_replace_scorm_package"],
]);
// Moodle's own course reports. Four are aggregate; the participation report
// names the people it counted only when the request asks for it, and the MCP
// runtime projects those identities through the course participant roster.
const MOODLE_COURSE_REPORT_READ_OPERATIONS = new Map([
  ["moodle.form.report.activity.read.v1", { toolName: "moodle_get_course_activity_report", prefix: "moodle_course_activity_report" }],
  ["moodle.form.report.participation.read.v1", { toolName: "moodle_get_course_participation_report", prefix: "moodle_course_participation_report" }],
  ["moodle.form.report.completion.read.v1", { toolName: "moodle_get_course_completion_report", prefix: "moodle_course_completion_report" }],
  ["moodle.form.report.log_summary.read.v1", { toolName: "moodle_get_course_log_summary", prefix: "moodle_course_log_summary" }],
  ["moodle.form.report.dates.read.v1", { toolName: "moodle_get_course_dates_report", prefix: "moodle_course_dates_report" }],
]);
// Moodle's own system administration pages, read-only. Both reads fail closed
// when Moodle does not serve the administration page, and neither adds a write.
const MOODLE_SITE_ADMINISTRATION_READ_OPERATIONS = new Map([
  ["moodle.form.admin.site_inventory.read.v1", { toolName: "moodle_get_site_inventory", prefix: "moodle_site_inventory" }],
  ["moodle.form.admin.role_definitions.read.v1", { toolName: "moodle_get_role_definitions", prefix: "moodle_role_definitions" }],
]);
const MOODLE_ACTIVITY_CONTENT_READ_OPERATIONS = new Map([
  ["moodle.form.choice.options.read.v1", { toolName: "moodle_get_choice_options", prefix: "moodle_choice_options" }],
  ["moodle.form.choice.response_summary.read.v1", { toolName: "moodle_get_choice_response_summary", prefix: "moodle_choice_response_summary" }],
  ["moodle.form.feedback.items.read.v1", { toolName: "moodle_get_feedback_items", prefix: "moodle_feedback_items" }],
  ["moodle.form.feedback.response_summary.read.v1", { toolName: "moodle_get_feedback_response_summary", prefix: "moodle_feedback_response_summary" }],
  ["moodle.form.data.fields.read.v1", { toolName: "moodle_get_database_fields", prefix: "moodle_database_fields" }],
  ["moodle.form.data.entry_summary.read.v1", { toolName: "moodle_get_database_entry_summary", prefix: "moodle_database_entry_summary" }],
]);
// One child record of a Choice, a Feedback, or a Database. Each write reads
// the complete child list first, binds the exact record, refuses while the
// activity holds responses or entries, sends one POST, and reads the list back.
const MOODLE_ACTIVITY_CONTENT_WRITE_OPERATIONS = new Map([
  ["moodle.form.choice.option.write.v1", { toolName: "moodle_update_choice_option", prefix: "moodle_choice_option" }],
  ["moodle.form.feedback.item.create.write.v1", { toolName: "moodle_create_feedback_item", prefix: "moodle_feedback_item" }],
  ["moodle.form.feedback.item.write.v1", { toolName: "moodle_update_feedback_item", prefix: "moodle_feedback_item" }],
  ["moodle.form.data.field.create.write.v1", { toolName: "moodle_create_database_field", prefix: "moodle_database_field" }],
  ["moodle.form.data.field.write.v1", { toolName: "moodle_update_database_field", prefix: "moodle_database_field" }],
]);
const MOODLE_FORUM_EXPORT_OPERATION_KEY = "moodle.form.mod.forum.export.read.v1";
const MOODLE_GROUP_MAP_OPERATION_KEY = "moodle.page.group.membership_map.read.v1";
const MOODLE_COURSE_PARTICIPANTS_OPERATION_KEY = "moodle.form.enrol.participants.read.v1";
const MOODLE_ENROLMENT_METHODS_OPERATION_KEY = "moodle.form.enrol.methods.read.v1";
const MOODLE_PARTICIPANT_ENROLMENT_OPERATION_KEY = "moodle.form.enrol.participant.read.v1";
// Enrolment and role assignment are separate concepts in Moodle, so each of
// these five writes is its own operation with its own approval. Every one of
// them binds the person through the course participant roster inside the page.
const MOODLE_ENROLMENT_WRITE_OPERATIONS = new Map([
  ["moodle.form.enrol.participant.enrol.write.v1", "moodle_enrol_participant"],
  ["moodle.form.enrol.participant.suspend.write.v1", "moodle_suspend_participant"],
  ["moodle.form.enrol.participant.unenrol.write.v1", "moodle_unenrol_participant"],
  ["moodle.ajax.core_update_inplace_editable.user_roles.assign.v1", "moodle_assign_role"],
  ["moodle.ajax.core_update_inplace_editable.user_roles.remove.v1", "moodle_remove_role"],
]);
const MOODLE_ASSIGNMENT_SUBMISSION_SUMMARY_OPERATION_KEY = "moodle.form.assign.submissions.read.v1";
const MOODLE_ASSIGNMENT_SUBMISSION_OPERATION_KEY = "moodle.form.assign.submission.read.v1";
const MOODLE_ASSIGNMENT_FEEDBACK_OPERATION_KEY = "moodle.form.assign.feedback.read.v1";
const CANVAS_CLASSIC_QUIZ_SUBMISSION_SUMMARY_OPERATION_KEY = "canvas.api.v1.course.quiz.submissions.aggregate.read.v1";
const CANVAS_COURSE_SUMMARY_OPERATIONS = new Map([
  ["canvas.api.v1.course.assignment.submissions.aggregate.read.v1", "canvas_get_assignment_submission_summary"],
  ["canvas.api.v1.course.gradebook.aggregate.read.v1", "canvas_get_course_gradebook_summary"],
  ["canvas.api.v1.course.activity.aggregate.read.v1", "canvas_get_course_activity_summary"],
]);
const MOODLE_QUIZ_ATTEMPT_SUMMARY_OPERATION_KEY = "moodle.form.quiz.attempt_summary.read.v1";
const MOODLE_QUIZ_ATTEMPT_DETAIL_OPERATION_KEY = "moodle.form.quiz.attempt_detail.read.v1";
const MOODLE_QUIZ_MANUAL_GRADING_QUEUE_OPERATION_KEY = "moodle.form.quiz.manual_grading_queue.read.v1";
const MOODLE_QUIZ_REGRADE_REPORT_OPERATION_KEY = "moodle.form.quiz.regrade_report.read.v1";
const MOODLE_FORUM_ACTIVITY_SUMMARY_OPERATION_KEY = "moodle.form.forum.activity_summary.read.v1";
const MOODLE_SCORM_ATTEMPT_SUMMARY_OPERATION_KEY = "moodle.form.scorm.attempt_summary.read.v1";
const MOODLE_SCORM_LEARNER_REPORT_OPERATION_KEY = "moodle.form.scorm.learner_report.read.v1";
const MOODLE_GRADE_REPORT_SUMMARY_OPERATION_KEY = "moodle.form.grade.report.summary.read.v1";
const MOODLE_LEARNER_GRADE_REPORT_OPERATION_KEY = "moodle.form.grade.report.learner.read.v1";
const MOODLE_QUESTION_BANK_IMPACT_SCOPE_OPERATION_KEY = "moodle.form.question.bank.impact_scope.read.v1";
const MOODLE_LESSON_PAGE_LIST_OPERATION_KEY = "moodle.form.lesson.pages.read.v1";
const MOODLE_LESSON_PAGE_OPERATION_KEY = "moodle.form.lesson.page.read.v1";
// Add, rewrite, move, and delete one page of one Lesson. Each one reads the
// complete page graph, acts once, and requires that graph back.
const MOODLE_LESSON_PAGE_WRITE_OPERATION_KEYS = new Set([
  "moodle.form.lesson.page.create.v1",
  "moodle.form.lesson.page.update.v1",
  "moodle.form.lesson.page.move.v1",
  "moodle.form.lesson.page.delete.v1",
]);
// Forum discussion and post lifecycle. One executor holds the posting target
// read and every change to a discussion, because each one binds the same Forum
// through the same native course/modedit.php form.
const MOODLE_FORUM_POST_OPERATION_KEYS = new Set([
  "moodle.form.forum.post_target.read.v1",
  "moodle.form.forum.discussion.create.write.v1",
  "moodle.form.forum.post.reply.write.v1",
  "moodle.form.forum.discussion.lock.write.v1",
  "moodle.form.forum.discussion.pin.write.v1",
  "moodle.form.forum.discussion.subscription.write.v1",
]);
// The group and grouping lifecycle of one course, and the group mode of one
// activity in it. One executor holds them because each one binds the same
// course through Moodle's own group-management routes.
const MOODLE_GROUPS_LIFECYCLE_OPERATION_KEYS = new Set([
  "moodle.page.group.groupings.read.v1",
  "moodle.form.group.create.v1",
  "moodle.form.group.update.v1",
  "moodle.form.group.delete.v1",
  "moodle.form.group.member.add.v1",
  "moodle.form.group.member.remove.v1",
  "moodle.form.grouping.create.v1",
  "moodle.form.grouping.update.v1",
  "moodle.form.grouping.groups.set.v1",
  "moodle.ajax.core_courseformat_update_course.cm_groupmode.v1",
]);
// Glossary entries and Wiki pages. One executor holds both, because each
// operation binds its activity through the same native course/modedit.php form
// and then reads or writes one child record of it.
const MOODLE_GLOSSARY_WIKI_OPERATION_KEYS = new Set([
  "moodle.form.glossary.entries.read.v1",
  "moodle.form.glossary.entry.read.v1",
  "moodle.form.glossary.entry.create.write.v1",
  "moodle.form.glossary.entry.update.write.v1",
  "moodle.form.wiki.pages.read.v1",
  "moodle.form.wiki.page.read.v1",
  "moodle.form.wiki.page.update.write.v1",
]);
// The External tool route. It reads and writes activity settings only. It never
// launches the tool, never runs deep linking, and never carries a consumer key
// or a shared secret out of the page.
const MOODLE_LTI_OPERATION_KEYS = new Set([
  "moodle.form.course.modedit.lti.read.v1",
  "moodle.form.course.modedit.lti.create.read.v1",
  "moodle.form.course.modedit.lti.create.write.v1",
  "moodle.form.course.modedit.lti.write.v1",
]);
// The BigBlueButton route. It reads activity and creation settings and creates
// one hidden room with its schedule. Morrow performs no BigBlueButton server
// action: it never joins, starts or ends a meeting, never asks for a recording,
// and opens no /mod/bigbluebuttonbn page.
const MOODLE_BIGBLUEBUTTON_OPERATION_KEYS = new Set([
  "moodle.form.course.modedit.bigbluebuttonbn.read.v1",
  "moodle.form.course.modedit.bigbluebuttonbn.create.read.v1",
  "moodle.form.course.modedit.bigbluebuttonbn.create.write.v1",
  "moodle.form.course.modedit.bigbluebuttonbn.write.v1",
]);
// The H5P activity route. It reads activity and creation settings, creates one
// hidden activity from one reviewed .h5p package, replaces a saved package,
// and edits bounded settings.
// It never opens /mod/h5pactivity/view.php, an attempt report, or the H5P
// player, and it refuses a form whose package comes from the content bank.
const MOODLE_H5P_OPERATION_KEYS = new Set([
  "moodle.form.course.modedit.h5pactivity.read.v1",
  "moodle.form.course.modedit.h5pactivity.create.read.v1",
  "moodle.form.course.modedit.h5pactivity.create.write.v1",
  "moodle.form.course.modedit.h5pactivity.package.replace.write.v1",
  "moodle.form.course.modedit.h5pactivity.write.v1",
]);
// Phase one of the hidden Question bank isolation route: create the activity,
// then realize its default category as a separate approved change.
const MOODLE_QBANK_OPERATION_KEYS = new Set([
  "moodle.form.course.modedit.qbank.create.read.v1",
  "moodle.form.course.modedit.qbank.create.write.v1",
  "moodle.form.course.modedit.qbank.read.v1",
  "moodle.form.question.bank.default_category.realize.write.v1",
]);
// Phase two of the same route: create one new question in that bank category,
// then add that one entry to the approved Quiz as a separate approved change.
const MOODLE_QBANK_QUESTION_OPERATION_KEYS = new Set([
  "moodle.form.question.bank.editquestion.create.read.v1",
  "moodle.form.question.bank.editquestion.create.write.v1",
  "moodle.form.mod.quiz.qbank_question.add.read.v1",
  "moodle.form.mod.quiz.qbank_question.add.write.v1",
]);
// The Quiz slot layout and the four changes to it. None of them reaches a
// Question bank entry.
const MOODLE_QUIZ_STRUCTURE_OPERATION_KEYS = new Set([
  "moodle.form.mod.quiz.edit.structure.read.v1",
  "moodle.form.mod.quiz.edit.slot.move.write.v1",
  "moodle.form.mod.quiz.edit.slot.maxmark.write.v1",
  "moodle.form.mod.quiz.edit.slot.pagebreak.write.v1",
  "moodle.form.mod.quiz.edit.slot.remove.write.v1",
]);
// Copy, remove, and exact placement for one activity. Each one reads the
// complete course state, acts once, and requires that state back.
const MOODLE_ACTIVITY_LIFECYCLE_OPERATION_KEYS = new Set([
  "moodle.ajax.core_courseformat_update_course.cm_duplicate.v1",
  "moodle.ajax.core_courseformat_update_course.cm_delete.v1",
  "moodle.ajax.core_courseformat_update_course.cm_move_to_position.v1",
]);
// Add, remove, and exact placement for one course section. Each one reads the
// complete course state and the course format, acts once, and requires that
// state back with the format unchanged.
const MOODLE_SECTION_OPERATION_KEYS = new Set([
  "moodle.ajax.core_courseformat_update_course.section_add.v1",
  "moodle.ajax.core_courseformat_update_course.section_delete.v1",
  "moodle.ajax.core_courseformat_update_course.section_move_after.v1",
]);
// The calendar of one course. Every one of them states the civil time zone it
// read or wrote a wall-clock date in, and converts none.
const MOODLE_CALENDAR_OPERATION_KEYS = new Set([
  "moodle.ajax.core_calendar.course_events.read.v1",
  "moodle.ajax.core_calendar.course_dates.read.v1",
  "moodle.ajax.core_calendar.event.read.v1",
  "moodle.ajax.core_calendar.event_create.write.v1",
  "moodle.ajax.core_calendar.event_update.write.v1",
  "moodle.ajax.core_calendar.event_delete.write.v1",
]);
// One Moodle Subsection, the activities it holds, and one hidden create. Each
// one reads the complete subsection pairing of the course before it answers.
const MOODLE_SUBSECTION_OPERATION_KEYS = new Set([
  "moodle.state.subsection.read.v1",
  "moodle.state.subsection.contents.read.v1",
  "moodle.form.course.modedit.subsection.create.write.v1",
]);
// The Workshop settings read, its creation form, one hidden create, a bounded
// settings change, and the stored phase. None of them changes a phase, and none
// of them opens /mod/workshop/view.php.
const MOODLE_WORKSHOP_OPERATION_KEYS = new Set([
  "moodle.form.course.modedit.workshop.read.v1",
  "moodle.form.course.modedit.workshop.create.read.v1",
  "moodle.form.course.modedit.workshop.create.write.v1",
  "moodle.form.course.modedit.workshop.write.v1",
  "moodle.form.workshop.phase.read.v1",
]);
const RENDER_CHECK_DOCUMENT_PATH = "render-check/render-check-host.html";
const RENDER_CHECK_IDLE_MS = 30_000;
let renderCheckDocument = null;
let renderCheckIdleTimer = null;

/** The verified test student id per connected course, learned from Canvas itself. */
const courseTestStudentIds = new Map();
// The offscreen document owns decoded image handles until they are scrubbed,
// cleared, or expire, so it must stay alive while any handle is pending.
const IMAGE_HANDLE_TTL_MS = 2 * 60_000;
const pendingImageHandles = new Map();
function hasPendingImageHandles() {
  const now = Date.now();
  for (const [handle, expiresAt] of pendingImageHandles) {
    if (expiresAt <= now) pendingImageHandles.delete(handle);
  }
  return pendingImageHandles.size > 0;
}
const IMAGE_OCR_MESSAGE_TYPE = "morrow_image_ocr";
const IMAGE_SCRUB_MESSAGE_TYPE = "morrow_image_scrub";
const IMAGE_OCR_MAX_BYTES = 20 * 1024 * 1024;
const IMAGE_OCR_TIMEOUT_MS = 30_000;
const COURSE_FILE_STORAGE_ACCESS_KEY = "courseFileStorageAccessEnabled";
const COURSE_FILE_STORAGE_ORIGINS = Object.freeze(["https://*/*"]);
const COURSE_FILE_READ_TIMEOUT_MS = 30_000;
const COURSE_CONNECTION_INTENT_KEY = "pendingCourseConnection";
const COURSE_CONNECTION_AUTHORITY_KEY = "courseConnectionAuthority";
const COURSE_CONNECTION_AUTHORITY_SCHEMA = "morrow.course-connection-authority.v1";
const COURSE_CONNECTION_INTENT_TTL_MS = 60_000;
// How long one confirmed course-site match is kept for reads and status. Short enough that a person
// who signs out or moves that tab waits about a second for Morrow to notice, and long enough that a
// burst of reads against one course site shares one page round trip. Writes never read it.
const ANCHOR_VERIFICATION_TTL_MS = 2_000;
const SETUP_GUIDE_PATH = "onboarding/onboarding.html";
// How long openPlatform waits for the tab it opened to finish loading before it gives up and hands
// the tab to the person to sign in. D1a: a closed course site opens with no consent step.
const OPEN_PLATFORM_LOAD_TIMEOUT_MS = 20_000;
// WI-1.3: fires refreshBadge() when the soonest valid Edit permission ends, so the badge clears
// itself with no other event to prompt it. `--action` from docs/brand/MORROW-BRAND.md.
const BADGE_ALARM_NAME = "morrow-badge";
const BADGE_ACTION_COLOR = "#253FEA";
const CANVAS_CONTENT_GUARD_OPERATIONS = Object.freeze([
  Object.freeze({ kind: "page_text", toolName: "canvas_update_create_page_courses", key: "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses" }),
  Object.freeze({ kind: "page_image_alt", toolName: "canvas_update_create_page_courses", key: "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses" }),
  Object.freeze({ kind: "assignment_text", toolName: "canvas_edit_assignment", key: "PUT /v1/courses/{course_id}/assignments/{id}#edit_assignment" }),
  Object.freeze({ kind: "assignment_image_alt", toolName: "canvas_edit_assignment", key: "PUT /v1/courses/{course_id}/assignments/{id}#edit_assignment" }),
  Object.freeze({ kind: "discussion_text", toolName: "canvas_update_topic_courses", key: "PUT /v1/courses/{course_id}/discussion_topics/{topic_id}#update_topic_courses" }),
  Object.freeze({ kind: "classic_quiz_description_text", toolName: "canvas_edit_quiz", key: "PUT /v1/courses/{course_id}/quizzes/{id}#edit_quiz" }),
  Object.freeze({ kind: "calendar_text", toolName: "canvas_update_calendar_event", key: "PUT /v1/calendar_events/{id}#update_calendar_event" }),
  Object.freeze({ kind: "syllabus_text", toolName: "canvas_update_course", key: "PUT /v1/courses/{id}#update_course" }),
  Object.freeze({ kind: "discussion_image_alt", toolName: "canvas_update_topic_courses", key: "PUT /v1/courses/{course_id}/discussion_topics/{topic_id}#update_topic_courses" }),
  Object.freeze({ kind: "classic_quiz_description_image_alt", toolName: "canvas_edit_quiz", key: "PUT /v1/courses/{course_id}/quizzes/{id}#edit_quiz" }),
  Object.freeze({ kind: "classic_quiz_question_image_alt", toolName: "canvas_update_existing_quiz_question", key: "PUT /v1/courses/{course_id}/quizzes/{quiz_id}/questions/{id}#update_existing_quiz_question" }),
  Object.freeze({ kind: "new_quiz_item_image_alt", toolName: "canvas_update_quiz_item", key: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item" }),
  Object.freeze({ kind: "new_quiz_choice_image_alt", toolName: "canvas_update_quiz_item", key: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item" }),
  Object.freeze({ kind: "new_quiz_answer_feedback_image_alt", toolName: "canvas_update_quiz_item", key: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item" }),
  Object.freeze({ kind: "new_quiz_feedback_image_alt", toolName: "canvas_update_quiz_item", key: "PATCH /quiz/v1/courses/{course_id}/quizzes/{assignment_id}/items/{item_id}#update_quiz_item" }),
]);
const state = { socket: null, generation: 0, courseDataAuthorityGeneration: 0, accepted: null, authenticationProblem: null, versionMismatch: false, ownership: null, takeoverRequested: false, updatePending: false, catalog: null, operations: new Map(), handshakeDeadline: null, reconnectTimer: null, reconnectAttempt: 0, writeQueues: new Map(), storageQueue: Promise.resolve(), pairingFetchControllers: new Set(), bridgeCommands: new Map(), privateChat: null, privateChatClosed: null, privateChatAskAt: 0, privateChatPreviewRoster: null, privateChatLabels: {}, reviewsWaiting: 0, reviews: [], unresolvedWaiting: 0, unresolved: [] };
const canvasUploadObservers = new Map();
// siteAnchorId -> the last course-site match, or the probe that is finding one now.
const anchorVerifications = new Map();
// siteAnchorId -> the Moodle release read for this worker session.
const moodleVersionCache = new Map();
const bridgeMaintenance = createBridgeMaintenance();

async function sha256(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256Bytes(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function bridgeNonce() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function bridgeAuthenticationProofPayload(direction, authentication, serverNonce) {
  return JSON.stringify([
    `morrow.bridge.${direction}-proof.v1`,
    PROTOCOL_VERSION,
    BRIDGE_PATH,
    authentication.clientNonce,
    serverNonce,
    authentication.extensionId,
    authentication.runtimeRevision,
    authentication.catalogDigest,
  ]);
}

async function bridgeAuthenticationProof(token, direction, authentication, serverNonce) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(token),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const proof = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(bridgeAuthenticationProofPayload(direction, authentication, serverNonce)),
  );
  return Array.from(new Uint8Array(proof), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function sameBridgeProof(expected, actual) {
  if (!/^[0-9a-f]{64}$/.test(expected) || !/^[0-9a-f]{64}$/.test(actual)) return false;
  let different = 0;
  for (let index = 0; index < expected.length; index += 1) different |= expected.charCodeAt(index) ^ actual.charCodeAt(index);
  return different === 0;
}

function responseContentType(value) {
  return typeof value === "string" ? value.split(";", 1)[0].trim().toLowerCase() : "";
}

function exactCourseFileReadArguments(args, binding) {
  if (!args || typeof args !== "object" || Array.isArray(args)
    || Object.keys(args).length !== 2 || !Object.hasOwn(args, "course_id") || !Object.hasOwn(args, "file_id")) return null;
  const courseId = decimalId(args.course_id);
  const fileId = decimalId(args.file_id);
  return courseId && courseId === binding.courseId && fileId ? { courseId, fileId } : null;
}

function sameCourseFileVersion(left, right) {
  return left && right
    && left.id === right.id
    && left.size === right.size
    && left.content_type === right.content_type
    && left.updated_at === right.updated_at
    && left.modified_at === right.modified_at;
}

async function courseFileStorageAccessEnabled() {
  const stored = await chrome.storage.local.get(COURSE_FILE_STORAGE_ACCESS_KEY);
  if (stored[COURSE_FILE_STORAGE_ACCESS_KEY] !== true) return false;
  return await chrome.permissions.contains({ origins: COURSE_FILE_STORAGE_ORIGINS }).catch(() => false);
}

async function boundedResponseBytes(response, limit, signal) {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null && (!/^(?:0|[1-9][0-9]*)$/.test(declaredLength) || Number(declaredLength) > limit)) {
    try { const cancellation = response?.body?.cancel?.(); if (cancellation && typeof cancellation.catch === "function") void cancellation.catch(() => {}); } catch {}
    throw new Error("canvas_file_content_too_large");
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      if (signal.aborted) throw new Error("canvas_file_content_timeout");
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new Error("canvas_file_content_stream_invalid");
      length += value.byteLength;
      if (length > limit) {
        try { const cancellation = reader.cancel("canvas_file_content_too_large"); if (cancellation && typeof cancellation.catch === "function") void cancellation.catch(() => {}); } catch {}
        throw new Error("canvas_file_content_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Base64 for one bounded byte read, in chunks so a large image never overflows the call stack. */
function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

/**
 * The one bounded course-file byte read. Both file routes use it, so the text
 * route and the structural signal route share exactly the same boundary: the
 * user's file-access opt-in, fresh course-scoped metadata read in the bound
 * Canvas tab, a supported declared type, the 1 MiB cap, one credential-free
 * fetch of the canonical download URL, an exact byte-length match, the SHA-256
 * digest of those bytes, and a second fresh metadata read that must return the
 * same file version. The signed download URL never leaves this function.
 */
async function readCanvasCourseFileBytes(binding, fileId, expiresAt, contentTypeSupported) {
  const deadline = boundedCommandDeadline(expiresAt, COURSE_FILE_READ_TIMEOUT_MS);
  if (!deadline) return { ok: false, sent: false, error: "canvas_file_content_timeout" };
  if (!await courseFileStorageAccessEnabled()) return { ok: false, sent: false, error: "canvas_file_storage_access_required" };
  if (!commandDeadlineCurrent(deadline)) return { ok: false, sent: false, error: "canvas_file_content_timeout" };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
  try {
    const pageInput = {
      binding: { courseId: binding.courseId, origin: binding.origin, principalId: binding.principalId },
      fileId,
      includeDownloadUrl: true,
    };
    if (!commandDeadlineCurrent(deadline)) throw new Error("canvas_file_content_timeout");
    const [preparedExecution] = await chrome.scripting.executeScript({
      target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeCanvasCourseFileTextInPage, args: [JSON.stringify(pageInput)],
    });
    const prepared = preparedExecution?.result;
    if (!prepared?.ok || !prepared.version || !prepared.file || typeof prepared.downloadUrl !== "string") {
      return { ok: false, sent: false, error: prepared?.error || "canvas_file_metadata_unavailable" };
    }
    const downloadUrl = canvasCourseFileDownloadUrl(prepared.downloadUrl, binding.origin, fileId);
    if (!downloadUrl || String(prepared.version.id) !== fileId) {
      return { ok: false, sent: false, error: "canvas_file_download_url_refused" };
    }
    if (!contentTypeSupported(prepared.version.content_type)) {
      return { ok: false, sent: false, error: "canvas_file_content_type_unsupported" };
    }
    if (!Number.isSafeInteger(prepared.version.size) || prepared.version.size < 0 || prepared.version.size > MAX_FILE_TEXT_BYTES) {
      return { ok: false, sent: false, error: "canvas_file_content_too_large" };
    }
    if (!commandDeadlineCurrent(deadline)) throw new Error("canvas_file_content_timeout");
    const response = await fetch(downloadUrl, {
      credentials: "omit",
      redirect: "follow",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    let finalUrl;
    try { finalUrl = new URL(response.url); } catch { try { const cancellation = response?.body?.cancel?.(); if (cancellation && typeof cancellation.catch === "function") void cancellation.catch(() => {}); } catch {} return { ok: false, sent: true, error: "canvas_file_final_url_invalid" }; }
    if (!response.ok || finalUrl.protocol !== "https:") return { ok: false, sent: true, status: response.status, error: "canvas_file_content_fetch_failed" };
    if (responseContentType(response.headers.get("content-type")) !== prepared.version.content_type) {
      return { ok: false, sent: true, status: response.status, error: "canvas_file_content_type_mismatch" };
    }
    const bytes = await boundedResponseBytes(response, MAX_FILE_TEXT_BYTES, controller.signal);
    if (bytes.byteLength !== prepared.version.size) return { ok: false, sent: true, status: response.status, error: "canvas_file_content_size_mismatch" };
    const digest = await sha256Bytes(bytes);
    if (!commandDeadlineCurrent(deadline)) throw new Error("canvas_file_content_timeout");
    const [verificationExecution] = await chrome.scripting.executeScript({
      target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeCanvasCourseFileTextInPage,
      args: [JSON.stringify({ ...pageInput, includeDownloadUrl: false })],
    });
    const verified = verificationExecution?.result;
    if (!verified?.ok || !sameCourseFileVersion(prepared.version, verified.version)) {
      return { ok: false, sent: true, status: response.status, error: verified?.error || "canvas_file_changed_during_read" };
    }
    return { ok: true, sent: true, status: response.status, version: prepared.version, file: prepared.file, bytes, digest };
  } catch (error) {
    return { ok: false, sent: false, error: controller.signal.aborted ? "canvas_file_content_timeout" : "canvas_file_content_interrupted" };
  } finally {
    clearTimeout(timeout);
  }
}

async function executeCanvasCourseFileText(binding, operation, args, expiresAt) {
  const requested = exactCourseFileReadArguments(args, binding);
  if (operation?.key !== "CANVAS_COURSE_FILE_TEXT GET /v1/courses/{course_id}/files/{file_id}/text"
    || operation?.toolName !== "canvas_read_course_file_text" || operation?.readOnly !== true || !requested) {
    return { ok: false, sent: false, error: "canvas_file_text_arguments_invalid" };
  }
  const read = await readCanvasCourseFileBytes(binding, requested.fileId, expiresAt, canvasFileTextContentTypeSupported);
  if (!read.ok) return read;
  let content;
  try { content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(read.bytes); } catch { return { ok: false, sent: true, status: read.status, error: "canvas_file_content_utf8_invalid" }; }
  return {
    schema: "morrow.canvas-course-file-text.v1", ok: true, sent: true, status: read.status, truncated: false,
    data: { ...read.file, content, content_sha256: read.digest, content_byte_length: read.bytes.byteLength }, snapshot_digest: read.digest,
  };
}

/**
 * The same bounded read for a PDF or Office document, returning structural
 * signals only. The bytes stay inside this worker: the result carries counts,
 * presence states, one language-value length, and the digest of the bytes those
 * signals came from. A structure the reader cannot parse refuses the read.
 */
async function executeCanvasCourseFileSignals(binding, operation, args, expiresAt) {
  const requested = exactCourseFileReadArguments(args, binding);
  if (operation?.key !== CANVAS_FILE_SIGNALS_OPERATION_KEY || operation?.toolName !== CANVAS_FILE_SIGNALS_TOOL_NAME
    || operation?.readOnly !== true || !requested) {
    return { ok: false, sent: false, error: "canvas_file_signals_arguments_invalid" };
  }
  const read = await readCanvasCourseFileBytes(binding, requested.fileId, expiresAt, canvasFileSignalsContentTypeSupported);
  if (!read.ok) return read;
  const signals = await canvasCourseFileSignals(read.bytes, read.version.content_type);
  if (!signals.ok) return { ok: false, sent: true, status: read.status, error: signals.error };
  return {
    schema: CANVAS_FILE_SIGNALS_SCHEMA, ok: true, sent: true, status: read.status, truncated: false,
    data: { ...read.file, content_sha256: read.digest, content_byte_length: read.bytes.byteLength, file_signals: signals.signals },
    snapshot_digest: read.digest,
  };
}

async function catalog() {
  if (state.catalog) return state.catalog;
  const canvasApiText = await fetchBoundedCatalogText(chrome.runtime.getURL("generated/canvas-api-catalog.json"), "Canvas API catalog");
  const value = await parseCanvasApiCatalogText(canvasApiText);
  const canvasBrowserText = await fetchBoundedCatalogText(chrome.runtime.getURL("generated/canvas-browser-catalog.json"), "Canvas browser catalog");
  const canvasBrowser = parseBrowserCatalogText(canvasBrowserText, "canvas");
  const moodleText = await fetchBoundedCatalogText(chrome.runtime.getURL("generated/moodle-browser-catalog.json"), "Moodle browser catalog");
  const moodle = parseBrowserCatalogText(moodleText, "moodle");
  const canvasApiDigest = await sha256(stableJson(canvasApiCompatibilityContract(value)));
  const canvasBrowserDigest = await sha256(stableJson(browserCatalogCompatibilityContract(canvasBrowser)));
  const moodleBrowserDigest = await sha256(stableJson(browserCatalogCompatibilityContract(moodle)));
  const privateOperations = privateBridgeOperationContracts();
  if (stableJson(privateOperations) !== stableJson(PRIVATE_BRIDGE_OPERATION_CONTRACTS)) throw new Error("connector_private_contract_invalid");
  const privateCommandsDigest = await sha256(stableJson(privateBridgeCompatibilityContract(privateOperations)));
  const legacyCatalogDigest = await sha256(`${value.catalogDigest}\n${await sha256(canvasBrowserText)}\n${await sha256(moodleText)}`);
  state.catalog = {
    ...value,
    catalogDigest: await sha256(stableJson(bridgeCatalogCompatibilityContract(canvasApiDigest, canvasBrowserDigest, moodleBrowserDigest, privateCommandsDigest))),
    legacyCatalogDigest,
  };
  const operations = [
    ...value.operations.map((operation) => ({ ...operation, provider: "canvas" })),
    ...canvasBrowser.operations,
    ...moodle.operations,
    PRIVATE_CANVAS_CONVERSATION_OPERATION_RECORD,
  ];
  state.operations = new Map(operations.map((operation) => [operation.toolName, operation]));
  if (state.operations.size !== operations.length) throw new Error("connector_catalog_invalid");
  await migrateLegacyEditPolicies(state.catalog);
  return state.catalog;
}

function bridgeUrl() {
  return `ws://127.0.0.1:${PORT}${BRIDGE_PATH}`;
}

function httpUrl(path = "") {
  return `http://127.0.0.1:${PORT}${BRIDGE_PATH}${path}`;
}

// One frozen list per loaded catalog, so the Edit policy can keep what it derives from it.
let catalogOperationList = { source: null, list: Object.freeze([]) };

function catalogOperations() {
  if (catalogOperationList.source !== state.operations) {
    catalogOperationList = { source: state.operations, list: Object.freeze([...state.operations.values()]) };
  }
  return catalogOperationList.list;
}

async function storage() {
  return await chrome.storage.local.get(["token", "bindings", PAIRING_AUTHORITY_KEY, "siteAnchors", "editPolicies", "editPolicyRevisions", "firstCourseRead", "openPlatformWhenNeeded", "courseMeta", "courseAccessMode", "courseAccessRevision", "selectedCourseKeys", "accountCourseDiscovery"]);
}

/**
 * The revision of the person's course access choice. It rises on every commit, so a scan that
 * started under one choice can never write back under another.
 */
function courseAccessRevisionOf(stored) {
  return Number.isSafeInteger(stored?.courseAccessRevision) && stored.courseAccessRevision > 0
    ? stored.courseAccessRevision
    : 0;
}

function courseAccessKey(binding) {
  return `${binding.provider}\0${binding.origin}\0${binding.principalFingerprint || binding.principalId}\0${binding.courseId}`;
}

function selectedCourseKeys(stored) {
  return new Set(Array.isArray(stored.selectedCourseKeys)
    ? stored.selectedCourseKeys.filter((key) => typeof key === "string")
    : (stored.bindings || []).map(courseAccessKey));
}

function accountAnchorKey(anchors) {
  return JSON.stringify(anchors.map(({ siteAnchorId, provider, origin, principalFingerprint, principalId, sessionGeneration }) => ({ siteAnchorId, provider, origin, principalFingerprint, principalId, sessionGeneration })));
}

/**
 * Reads every enrolled-course page. Each page is fetched outside the storage queue, so a
 * concurrent connection or consent change is not held behind a slow school site. The cursor is
 * written back inside the queue after the authority generation is checked again.
 */
async function scanAccountCourses(stored, authorityGeneration) {
  const accessRevision = courseAccessRevisionOf(stored);
  const anchors = storedAnchors(stored.siteAnchors);
  const anchorKey = accountAnchorKey(anchors);
  const saved = stored.accountCourseDiscovery;
  const job = saved?.schema === "morrow.account-course-discovery.v1" && saved.anchorKey === anchorKey
    ? saved
    : { schema: "morrow.account-course-discovery.v1", anchorKey, anchorIndex: 0, next: null, visited: [], bindings: [], courseMeta: storedCourseMeta(stored.courseMeta), pagesRead: 0 };
  const discovered = new Map(job.bindings.map(binding => [binding.sourceBindingId, binding]));
  let courseMeta = job.courseMeta;
  const deadline = Date.now() + 20_000;
  let pages = 0;
  const persist = async (next, visited) => {
    const record = { ...job, next, visited: [...visited], bindings: [...discovered.values()], courseMeta };
    await queueStorageMutation(async () => {
      await requireCourseDataAuthority(authorityGeneration);
      const latest = await storage();
      if (courseAccessRevisionOf(latest) !== accessRevision) throw new Error("course_access_mode_changed");
      await setCourseDataBoundFields(chrome.storage.local, {
        accountCourseDiscovery: record,
        selectedCourseKeys: [...selectedCourseKeys(latest)],
      }, latest, authorityGeneration);
    });
  };
  while (job.anchorIndex < anchors.length) {
    const anchor = anchors[job.anchorIndex];
    let next = job.next;
    const visited = new Set(job.visited);
    for (;;) {
      await requireCourseDataAuthority(authorityGeneration);
      if (pages >= 50 || Date.now() >= deadline) {
        await persist(next, visited);
        return { pending: true, discovered, courseMeta, anchorKey, accessRevision };
      }
      if (!await siteAnchorMatches(anchor, { fresh: true })) throw new Error("course_discovery_anchor_stale");
      const listed = await listAnchorCourses(anchor, next);
      if (!await siteAnchorMatches(anchor, { fresh: true })) throw new Error("course_discovery_anchor_stale");
      courseMeta = nextCourseMeta(courseMeta, anchor.origin, listed.courses);
      for (const course of listed.courses) {
        const sourceBindingId = `${anchor.siteAnchorId}:c${course.id}`;
        discovered.set(sourceBindingId, {
          sourceBindingId, siteAnchorId: anchor.siteAnchorId, provider: anchor.provider,
          origin: anchor.origin, ...(anchor.siteUrl ? { siteUrl: anchor.siteUrl } : {}),
          principalFingerprint: anchor.principalFingerprint, principalId: anchor.principalId,
          sessionGeneration: anchor.sessionGeneration, courseId: course.id, courseName: course.name,
          runtimeVerified: true, lastSeenAt: Date.now(),
        });
      }
      pages += 1;
      job.pagesRead += 1;
      if (listed.complete) {
        job.anchorIndex += 1;
        job.next = null;
        job.visited = [];
        next = null;
        visited.clear();
        break;
      }
      next = continuation(listed.next, anchor);
      const cursor = next && `${next.kind}:${next.value}`;
      if (!cursor || visited.has(cursor)) throw new Error("course_discovery_failed");
      visited.add(cursor);
      job.next = next;
      job.visited = [...visited];
      await persist(next, visited);
    }
  }
  return { pending: false, discovered, courseMeta, anchorKey, accessRevision };
}

/** Stops a scan whose access choice changed, without touching discovery, the alarm or the mode. */
async function supersededAccountScan(stored = null) {
  const latest = stored || await storage();
  return {
    courseAccessMode: latest.courseAccessMode === "account" ? "account" : "selected",
    courseCount: (latest.bindings || []).length,
    superseded: true,
  };
}

async function setAccountCourseAccess(authorityGeneration) {
  const stored = await storage();
  let scan;
  try {
    scan = await scanAccountCourses(stored, authorityGeneration);
  } catch (error) {
    if (messageCode(error) !== "course_access_mode_changed") throw error;
    return await supersededAccountScan();
  }
  const afterScan = await storage();
  if (courseAccessRevisionOf(afterScan) !== scan.accessRevision) return await supersededAccountScan(afterScan);
  if (scan.pending) {
    await chrome.alarms.create(ACCOUNT_COURSE_REFRESH_ALARM, { periodInMinutes: 1 });
    await refreshCanvasKeepWarm();
    return { courseAccessMode: "account", courseCount: (stored.bindings || []).length, discoveredCourseCount: scan.discovered.size, pending: true };
  }
  // Every anchor that was scanned must still be live before its courses become selected.
  for (const anchor of storedAnchors(afterScan.siteAnchors)) {
    if (!await siteAnchorMatches(anchor, { fresh: true })) throw new Error("course_discovery_anchor_stale");
  }
  const result = await queueStorageMutation(async () => {
    await requireCourseDataAuthority(authorityGeneration);
    const latest = await storage();
    if (courseAccessRevisionOf(latest) !== scan.accessRevision) return { superseded: true, courseAccessMode: latest.courseAccessMode === "account" ? "account" : "selected" };
    if (accountAnchorKey(storedAnchors(latest.siteAnchors)) !== scan.anchorKey) return { restart: true };
    const bindings = [...scan.discovered.values()];
    const retained = new Set(bindings.map((binding) => binding.sourceBindingId));
    const editPolicies = { ...storedPolicies(latest.editPolicies) };
    const editPolicyRevisions = { ...storedPolicyRevisions(latest.editPolicyRevisions) };
    for (const binding of latest.bindings || []) {
      if (retained.has(binding.sourceBindingId)) continue;
      const revision = Math.max(editPolicyRevisions[binding.sourceBindingId] || 0, editPolicies[binding.sourceBindingId]?.revision || 0);
      delete editPolicies[binding.sourceBindingId];
      editPolicyRevisions[binding.sourceBindingId] = revision + 1;
    }
    await setCourseDataBoundFields(chrome.storage.local, {
      courseAccessMode: "account", courseAccessRevision: scan.accessRevision + 1, selectedCourseKeys: [...selectedCourseKeys(latest)], bindings, courseMeta: scan.courseMeta, accountCourseDiscovery: null,
      editPolicies, editPolicyRevisions,
      ...(latest.firstCourseRead && !retained.has(latest.firstCourseRead.sourceBindingId) ? { firstCourseRead: null } : {}),
    }, latest, authorityGeneration);
    return { courseAccessMode: "account", courseCount: bindings.length };
  });
  if (result.superseded) return result;
  if (result.restart) return await setAccountCourseAccess(authorityGeneration);
  await chrome.alarms.create(ACCOUNT_COURSE_REFRESH_ALARM, { periodInMinutes: 5 });
  await refreshCanvasKeepWarm();
  await requireCourseDataAuthority(authorityGeneration);
  await publishBindings();
  return result;
}

async function setCourseAccessMode(mode, authorityGeneration = state.courseDataAuthorityGeneration) {
  if (mode !== "selected" && mode !== "account") throw new Error("course_access_mode_invalid");
  if (mode === "account") return await setAccountCourseAccess(authorityGeneration);
  const result = await queueStorageMutation(async (lease) => {
    await requireCourseDataAuthority(authorityGeneration);
    const stored = await storage();
    const selected = selectedCourseKeys(stored);
    let bindings = stored.bindings || [];
    let courseMeta = storedCourseMeta(stored.courseMeta);
    if (stored.courseAccessMode === "account") {
      bindings = bindings.filter((binding) => selected.has(courseAccessKey(binding)));
    }
    const retained = new Set(bindings.map((binding) => binding.sourceBindingId));
    const editPolicies = { ...storedPolicies(stored.editPolicies) };
    const editPolicyRevisions = { ...storedPolicyRevisions(stored.editPolicyRevisions) };
    for (const binding of stored.bindings || []) {
      if (retained.has(binding.sourceBindingId)) continue;
      const revision = Math.max(editPolicyRevisions[binding.sourceBindingId] || 0, editPolicies[binding.sourceBindingId]?.revision || 0);
      delete editPolicies[binding.sourceBindingId];
      editPolicyRevisions[binding.sourceBindingId] = revision + 1;
    }
    await setCourseDataBoundFields(chrome.storage.local, {
      courseAccessMode: mode, courseAccessRevision: courseAccessRevisionOf(stored) + 1, selectedCourseKeys: [...selected], bindings, courseMeta, accountCourseDiscovery: null,
      editPolicies, editPolicyRevisions,
      ...(stored.firstCourseRead && !retained.has(stored.firstCourseRead.sourceBindingId) ? { firstCourseRead: null } : {}),
    }, stored, authorityGeneration);
    return { courseAccessMode: mode, courseCount: bindings.length };
  });
  await chrome.alarms.clear(ACCOUNT_COURSE_REFRESH_ALARM);
  await requireCourseDataAuthority(authorityGeneration);
  await publishBindings();
  return result;
}

/** Whether any Canvas work waits, which is the only reason to keep the session warm. */
function canvasKeepWarmPending() {
  return (Number.isSafeInteger(state.reviewsWaiting) && state.reviewsWaiting > 0)
    || (Number.isSafeInteger(state.unresolvedWaiting) && state.unresolvedWaiting > 0)
    || state.bridgeCommands.size > 0
    || state.writeQueues.size > 0;
}

/**
 * Canvas slides its `canvas_session` cookie forward on any response. While a batch, review or
 * settlement waits, one background profile read every ten minutes keeps the signed-in anchor tab
 * valid without storing a Canvas token anywhere.
 */
async function touchCanvasAnchorSessions() {
  const stored = await storage().catch(() => null);
  if (!stored) return;
  for (const anchor of storedAnchors(stored.siteAnchors)) {
    if (anchor.provider !== "canvas") continue;
    await wakeAnchorTab(anchor.tabId).catch(() => undefined);
    try {
      await chrome.scripting.executeScript({
        target: { tabId: anchor.tabId, frameIds: [0] }, world: "MAIN",
        func: async (origin) => {
          try {
            const response = await fetch(`${origin}/api/v1/users/self/profile`, {
              credentials: "include", cache: "no-store", redirect: "error",
              headers: { Accept: "application/json+canvas-string-ids" },
            });
            try { response.body?.cancel?.(); } catch {}
            return response.status;
          } catch {
            return 0;
          }
        },
        args: [anchor.origin],
      });
    } catch {}
  }
}

let canvasKeepWarmActive = false;

/** Starts the keep-warm alarm only while Canvas work waits and a Canvas anchor exists. */
async function refreshCanvasKeepWarm() {
  if (!canvasKeepWarmPending()) {
    canvasKeepWarmActive = false;
    await chrome.alarms.clear(CANVAS_KEEP_WARM_ALARM).catch(() => undefined);
    return false;
  }
  if (canvasKeepWarmActive) return true;
  // Only the anchors are needed here, so a settings write is never delayed by this read.
  const stored = await chrome.storage.local.get("siteAnchors").catch(() => null);
  if (!stored || !storedAnchors(stored.siteAnchors).some((anchor) => anchor.provider === "canvas")) {
    await chrome.alarms.clear(CANVAS_KEEP_WARM_ALARM).catch(() => undefined);
    return false;
  }
  await chrome.alarms.create(CANVAS_KEEP_WARM_ALARM, { periodInMinutes: CANVAS_KEEP_WARM_MINUTES }).catch(() => undefined);
  canvasKeepWarmActive = true;
  return true;
}

async function refreshAccountCourses() {
  const stored = await storage();
  if (stored.courseAccessMode === "account" || stored.accountCourseDiscovery) await setCourseAccessMode("account");
}

async function courseDataConsentAccepted() {
  const saved = await chrome.storage.local.get(COURSE_DATA_CONSENT_KEY);
  return hasCourseDataConsent(saved[COURSE_DATA_CONSENT_KEY]);
}

async function requireCourseDataConsent() {
  if (!await courseDataConsentAccepted()) throw new Error("course_data_consent_required");
}

async function requireCourseDataAuthority(generation) {
  if (!await courseDataAuthorityCurrent(generation)) throw new Error("course_data_consent_required");
}

function invalidateCourseDataAuthority(socket = null) {
  state.courseDataAuthorityGeneration += 1;
  for (const active of state.bridgeCommands.values()) {
    if (!socket || active.socket === socket) active.cancelled = true;
  }
}

async function courseDataAuthorityCurrent(generation) {
  if (generation !== state.courseDataAuthorityGeneration) return false;
  const accepted = await courseDataConsentAccepted();
  return accepted && generation === state.courseDataAuthorityGeneration;
}

function bridgeConnectionCurrent(socket, authorityGeneration) {
  return state.socket === socket
    && socket?.readyState === WebSocket.OPEN
    && authorityGeneration === state.courseDataAuthorityGeneration;
}

async function bridgeConnectionAuthorityCurrent(socket, authorityGeneration) {
  if (!bridgeConnectionCurrent(socket, authorityGeneration)) return false;
  return await courseDataAuthorityCurrent(authorityGeneration)
    && bridgeConnectionCurrent(socket, authorityGeneration);
}

function discoveryArea() {
  return chrome.storage.session || chrome.storage.local;
}

async function discoveries() {
  return await discoveryArea().get("courseDiscoveries");
}

// The lease of the step that holds the storage queue, while that step runs. A queued step hands
// its lease to the helpers it awaits, so a nested write runs inside the step that holds the queue
// instead of waiting in the queue behind its own caller. A lease works only while its step still
// holds the queue; anything else waits its turn.
let heldStorageLease = null;

function queueStorageMutation(work) {
  const queued = state.storageQueue.catch(() => undefined).then(async () => {
    const lease = { active: true };
    heldStorageLease = lease;
    try {
      return await work(lease);
    } finally {
      lease.active = false;
      if (heldStorageLease === lease) heldStorageLease = null;
    }
  });
  state.storageQueue = queued.catch(() => undefined);
  return queued;
}

function storageMutationWithin(lease, work) {
  return lease?.active === true && heldStorageLease === lease ? work(lease) : queueStorageMutation(work);
}

async function restoreStorageFields(area, prior, keys) {
  const values = {};
  const removals = [];
  for (const key of keys) {
    if (prior[key] === undefined) removals.push(key);
    else values[key] = prior[key];
  }
  if (Object.keys(values).length > 0) await area.set(values);
  if (removals.length > 0) await area.remove(removals);
}

async function setCourseDataBoundFields(area, values, prior, authorityGeneration) {
  await requireCourseDataAuthority(authorityGeneration);
  await area.set(values);
  if (await courseDataAuthorityCurrent(authorityGeneration)) return;
  await restoreStorageFields(area, prior, Object.keys(values));
  throw new Error("course_data_consent_required");
}

function courseConnectionAuthority(status, revokedOrigins = [], expiresAt = 0) {
  return {
    schema: COURSE_CONNECTION_AUTHORITY_SCHEMA,
    generation: crypto.randomUUID(),
    status,
    changedAt: Date.now(),
    ...(status === "disconnected" ? { revokedOrigins: [...new Set(revokedOrigins)].sort(), expiresAt } : {}),
  };
}

function validCourseConnectionAuthority(value, status) {
  if (!value || value.schema !== COURSE_CONNECTION_AUTHORITY_SCHEMA || value.status !== status
    || typeof value.generation !== "string" || !/^[a-f0-9-]{36}$/.test(value.generation)
    || !Number.isSafeInteger(value.changedAt)) return false;
  if (status === "active") return true;
  return Array.isArray(value.revokedOrigins)
    && value.revokedOrigins.every((origin) => typeof origin === "string" && /^https:\/\/[^/*]+\/\*$/.test(origin))
    && Number.isFinite(value.expiresAt);
}

function courseConnectionAuthorityMatches(value, intent) {
  return validCourseConnectionAuthority(value, "active")
    && typeof intent?.authorityGeneration === "string"
    && intent.authorityGeneration === value.generation;
}

function pairingAuthority(generation, status) {
  return { schema: PAIRING_AUTHORITY_SCHEMA, generation, status, changedAt: Date.now() };
}

function pairingAuthorityMatches(authority, generation, status) {
  return authority?.schema === PAIRING_AUTHORITY_SCHEMA
    && authority.generation === generation
    && authority.status === status;
}

function hasExactKeys(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length
    && keys.every((key) => Object.hasOwn(value, key));
}

function pairingOffer(value) {
  if (!hasExactKeys(value, ["schema", "pairingId", "challenge", "confirmUrl", "expiresAt"])
    || value.schema !== "morrow.bridge.pairing.v2"
    || typeof value.pairingId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.pairingId)
    || typeof value.challenge !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value.challenge)
    || value.confirmUrl !== httpUrl(`/pair/${value.pairingId}/confirm`)
    || !Number.isSafeInteger(value.expiresAt)) return null;
  return value;
}

function pairingResult(value) {
  if (!hasExactKeys(value, ["schema", "status", "token"])
    || value.schema !== "morrow.bridge.pairing-result.v2"
    || value.status !== "approved"
    || typeof value.token !== "string" || value.token.length < 32 || value.token.length > 512) return null;
  return value;
}

/** Matches `bridgePairingProofPayload` in packages/bridge-protocol/src/index.ts. */
function bridgePairingProofPayload(pairing) {
  return JSON.stringify([
    "morrow.bridge.pairing-proof.v1",
    PROTOCOL_VERSION,
    BRIDGE_PATH,
    pairing.pairingId,
    pairing.challenge,
    pairing.extensionId,
    pairing.activeFolderChallengeId,
  ]);
}

// The key is the secret in the active-folder marker of the Bridge folder Morrow set up. A program
// that reaches Morrow only over HTTP cannot read it, so it cannot sign a pairing of its own.
async function bridgePairingProof(offer) {
  const folder = await bridgeMaintenance.activeFolderSecret();
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(folder.nonce), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(bridgePairingProofPayload({
    pairingId: offer.pairingId,
    challenge: offer.challenge,
    extensionId: folder.extensionId,
    activeFolderChallengeId: folder.challengeId,
  }))));
  let binary = "";
  for (const byte of signature) binary += String.fromCharCode(byte);
  return {
    extensionId: folder.extensionId,
    activeFolderChallengeId: folder.challengeId,
    proof: btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""),
  };
}

// Morrow names why it would not pair. A folder that is not the one Morrow set up, or a Bridge
// folder Morrow cannot confirm, needs the Bridge loaded again from Morrow's folder.
export function pairingRefusal(response, body) {
  const error = hasExactKeys(body, ["error"])
    ? body.error
    // The version_mismatch refusal carries expected/received details beside the error name.
    : body && typeof body === "object" && !Array.isArray(body) && body.error === "version_mismatch"
      ? "version_mismatch"
      : null;
  if (response.status === 409 && error === "version_mismatch") return "bridge_version_mismatch";
  if (response.status === 403 && error === "connector_identity_refused") return "bridge_version_mismatch";
  if ((response.status === 409 && error === "pairing_folder_unconfirmed")
    || (response.status === 403 && (error === "extension_identity_refused" || error === "pairing_proof_refused"))) {
    return "bridge_pairing_folder_unconfirmed";
  }
  return "bridge_pairing_refused";
}

async function boundedPairingJson(response, signal) {
  if (responseContentType(response.headers.get("content-type")) !== "application/json") { try { const cancellation = response?.body?.cancel?.(); if (cancellation && typeof cancellation.catch === "function") void cancellation.catch(() => {}); } catch {} throw new Error("bridge_pairing_response_invalid"); }
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null && (!/^(?:0|[1-9][0-9]*)$/.test(declaredLength) || Number(declaredLength) > PAIRING_RESPONSE_MAX_BYTES)) {
    try { const cancellation = response?.body?.cancel?.(); if (cancellation && typeof cancellation.catch === "function") void cancellation.catch(() => {}); } catch {}
    throw new Error("bridge_pairing_response_too_large");
  }
  if (!response.body) throw new Error("bridge_pairing_response_invalid");
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  let rejectAbort;
  const aborted = new Promise((_, reject) => { rejectAbort = reject; });
  const onAbort = () => rejectAbort(new Error("bridge_pairing_response_interrupted"));
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      if (signal.aborted) throw new Error("bridge_pairing_response_interrupted");
      const { done, value } = await Promise.race([reader.read(), aborted]);
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new Error("bridge_pairing_response_invalid");
      length += value.byteLength;
      if (length > PAIRING_RESPONSE_MAX_BYTES) {
        try { void reader.cancel("bridge_pairing_response_too_large").catch(() => {}); } catch {}
        throw new Error("bridge_pairing_response_too_large");
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (signal.aborted) {
      try { void reader.cancel("bridge_pairing_response_interrupted").catch(() => {}); } catch {}
    }
    try { reader.releaseLock(); } catch {}
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw new Error("bridge_pairing_response_invalid"); }
  try { return JSON.parse(text); } catch { throw new Error("bridge_pairing_response_invalid"); }
}

async function fetchPairing(input, init, readBody) {
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, PAIRING_RESPONSE_TIMEOUT_MS);
  state.pairingFetchControllers.add(controller);
  let answered = false;
  try {
    const response = await fetch(input, { ...init, signal: controller.signal });
    answered = true;
    return { response, body: await readBody(response, controller.signal) };
  } catch (error) {
    if (timedOut) throw new Error("bridge_pairing_response_timeout");
    if (controller.signal.aborted) throw new Error("bridge_pairing_response_interrupted");
    // Nothing answered at Morrow's local address, so the Morrow app is not running here.
    if (!answered) throw new Error("bridge_not_connected");
    throw error;
  } finally {
    clearTimeout(timeout);
    state.pairingFetchControllers.delete(controller);
  }
}

function abortPairingFetches() {
  for (const controller of state.pairingFetchControllers) controller.abort();
  state.pairingFetchControllers.clear();
}

async function settlePairing(pairingGeneration, status, values, authorityGeneration) {
  return await queueStorageMutation(async () => {
    if (!await courseDataAuthorityCurrent(authorityGeneration)) return false;
    const keys = [...new Set([PAIRING_AUTHORITY_KEY, ...Object.keys(values)])];
    const latest = await chrome.storage.local.get(keys);
    if (!pairingAuthorityMatches(latest[PAIRING_AUTHORITY_KEY], pairingGeneration, "requesting")) return false;
    await chrome.storage.local.set({ ...values, [PAIRING_AUTHORITY_KEY]: pairingAuthority(pairingGeneration, status) });
    if (!await courseDataAuthorityCurrent(authorityGeneration)) {
      await restoreStorageFields(chrome.storage.local, latest, keys);
      return false;
    }
    return true;
  });
}

function queueBindingWrite(sourceBindingId, work) {
  const queued = (state.writeQueues.get(sourceBindingId) || Promise.resolve()).catch(() => undefined).then(work);
  const settled = queued.finally(() => {
    if (state.writeQueues.get(sourceBindingId) === settled) state.writeQueues.delete(sourceBindingId);
    void refreshCanvasKeepWarm().catch(() => {});
  });
  state.writeQueues.set(sourceBindingId, settled);
  return settled;
}

function canvasListContinuationArguments(args) {
  const normalized = structuredClone(args || {});
  delete normalized.morrow_max_pages;
  if (normalized.morrow_list_resume && typeof normalized.morrow_list_resume === "object" && !Array.isArray(normalized.morrow_list_resume)) {
    normalized.morrow_list_resume = {};
  }
  return normalized;
}

function canvasListContinuationToken(args) {
  const value = args?.morrow_list_resume?.next_page;
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(value) ? value : null;
}

function canvasListContinuationBinding(binding, operation, argumentsSha256) {
  return {
    sourceBindingId: binding.sourceBindingId,
    origin: binding.origin,
    courseId: binding.courseId,
    principalId: binding.principalId,
    principalFingerprint: binding.principalFingerprint,
    sessionGeneration: binding.sessionGeneration,
    bridgeGeneration: state.generation,
    operationKey: operation.key,
    toolName: operation.toolName,
    argumentsSha256,
  };
}

function sameCanvasListContinuationBinding(record, expected) {
  return Object.entries(expected).every(([key, value]) => record?.[key] === value);
}

async function claimCanvasListContinuation(binding, operation, args) {
  if (operation.provider !== "canvas" || operation.readOnly !== true || args?.morrow_list_resume?.next_page === undefined) return null;
  const token = canvasListContinuationToken(args);
  if (!token) throw new Error("canvas_pagination_resume_refused");
  const argumentsSha256 = await sha256(stableJson(canvasListContinuationArguments(args)));
  const expected = canvasListContinuationBinding(binding, operation, argumentsSha256);
  return await queueStorageMutation(async () => {
    const area = chrome.storage.session;
    const stored = await area.get(CANVAS_LIST_CONTINUATIONS_KEY);
    const records = stored[CANVAS_LIST_CONTINUATIONS_KEY] && typeof stored[CANVAS_LIST_CONTINUATIONS_KEY] === "object"
      && !Array.isArray(stored[CANVAS_LIST_CONTINUATIONS_KEY]) ? { ...stored[CANVAS_LIST_CONTINUATIONS_KEY] } : {};
    const record = records[token];
    delete records[token];
    for (const [id, candidate] of Object.entries(records)) {
      if (!Number.isSafeInteger(candidate?.expiresAt) || candidate.expiresAt <= Date.now()) delete records[id];
    }
    await area.set({ [CANVAS_LIST_CONTINUATIONS_KEY]: records });
    if (!record || record.schema !== CANVAS_LIST_CONTINUATION_SCHEMA
      || !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= Date.now()
      || !Number.isSafeInteger(record.pagesRead) || record.pagesRead < 1 || record.pagesRead >= 500
      || typeof record.nextUrl !== "string" || record.nextUrl.length < 1 || record.nextUrl.length > 4_096
      || !sameCanvasListContinuationBinding(record, expected)) throw new Error("canvas_pagination_resume_refused");
    return { schema: CANVAS_LIST_CONTINUATION_STATE_SCHEMA, nextUrl: record.nextUrl, pagesRead: record.pagesRead };
  });
}

async function issueCanvasListContinuation(binding, operation, args, result) {
  const internal = result?._morrowListResumeState;
  if (internal === undefined) {
    if (result && Object.hasOwn(result, "morrow_next_page")) throw new Error("canvas_pagination_resume_refused");
    return result;
  }
  if (operation.provider !== "canvas" || operation.readOnly !== true || result?.ok !== true || result.truncated !== true
    || !args?.morrow_list_resume || typeof args.morrow_list_resume !== "object" || Array.isArray(args.morrow_list_resume)
    || !internal || typeof internal !== "object" || Array.isArray(internal)
    || Object.keys(internal).some((key) => !["schema", "nextUrl", "pagesRead"].includes(key))
    || internal.schema !== CANVAS_LIST_CONTINUATION_STATE_SCHEMA
    || !Number.isSafeInteger(internal.pagesRead) || internal.pagesRead < 1 || internal.pagesRead >= 500
    || internal.pagesRead !== result.morrow_pages_read || typeof internal.nextUrl !== "string" || internal.nextUrl.length > 4_096) {
    throw new Error("canvas_pagination_resume_refused");
  }
  let nextUrl;
  try { nextUrl = new URL(internal.nextUrl); } catch { throw new Error("canvas_pagination_resume_refused"); }
  if (nextUrl.protocol !== "https:" || nextUrl.origin !== binding.origin || nextUrl.username || nextUrl.password || nextUrl.hash) {
    throw new Error("canvas_pagination_resume_refused");
  }
  const argumentsSha256 = await sha256(stableJson(canvasListContinuationArguments(args)));
  const now = Date.now();
  const record = {
    schema: CANVAS_LIST_CONTINUATION_SCHEMA,
    ...canvasListContinuationBinding(binding, operation, argumentsSha256),
    nextUrl: nextUrl.href,
    pagesRead: internal.pagesRead,
    createdAt: now,
    expiresAt: now + CANVAS_LIST_CONTINUATION_TTL_MS,
  };
  const token = crypto.randomUUID().replaceAll("-", "");
  await queueStorageMutation(async () => {
    const area = chrome.storage.session;
    const stored = await area.get(CANVAS_LIST_CONTINUATIONS_KEY);
    const records = stored[CANVAS_LIST_CONTINUATIONS_KEY] && typeof stored[CANVAS_LIST_CONTINUATIONS_KEY] === "object"
      && !Array.isArray(stored[CANVAS_LIST_CONTINUATIONS_KEY]) ? { ...stored[CANVAS_LIST_CONTINUATIONS_KEY] } : {};
    for (const [id, candidate] of Object.entries(records)) {
      if (!Number.isSafeInteger(candidate?.expiresAt) || candidate.expiresAt <= now) delete records[id];
    }
    records[token] = record;
    const ordered = Object.entries(records).sort((left, right) => Number(left[1]?.createdAt || 0) - Number(right[1]?.createdAt || 0));
    for (const [id] of ordered.slice(0, Math.max(0, ordered.length - CANVAS_LIST_CONTINUATION_LIMIT))) delete records[id];
    await area.set({ [CANVAS_LIST_CONTINUATIONS_KEY]: records });
  });
  const publicResult = { ...result, morrow_next_page: token };
  delete publicResult._morrowListResumeState;
  return publicResult;
}

function storedPolicies(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function storedPolicyRevisions(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function storedAnchors(value) {
  return Array.isArray(value) ? value : [];
}

function storedDiscoveries(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

async function migrateLegacyEditPolicies(api) {
  await queueStorageMutation(async () => {
    const stored = await storage();
    const bindings = new Map((stored.bindings || []).map((binding) => [binding.sourceBindingId, binding]));
    const policies = { ...storedPolicies(stored.editPolicies) };
    const revisions = { ...storedPolicyRevisions(stored.editPolicyRevisions) };
    let changed = false;
    for (const [sourceBindingId, permission] of Object.entries(policies)) {
      const binding = bindings.get(sourceBindingId);
      if (!binding) continue;
      const migrated = await migrateLegacyEditPermission({
        permission,
        binding,
        legacyCatalogDigest: api.legacyCatalogDigest,
        catalogDigest: api.catalogDigest,
        policyRevision: revisions[sourceBindingId],
        operations: catalogOperations(),
      });
      if (!migrated) continue;
      policies[sourceBindingId] = migrated;
      revisions[sourceBindingId] = migrated.revision;
      changed = true;
    }
    if (changed) await chrome.storage.local.set({ editPolicies: policies, editPolicyRevisions: revisions });
  });
}

function decimalId(value) {
  const id = String(value || "");
  return /^[1-9][0-9]*$/.test(id) ? id : "";
}

function privateFilename(value) {
  return typeof value === "string" && value.length >= 1 && value.length <= 255 && value === value.trim()
    && value !== "." && value !== ".." && !/[\\/\u0000-\u001f]/.test(value)
    ? value
    : "";
}

function privateMoodleStagedFileOperation(operation) {
  return operation?.provider === "moodle"
    ? PRIVATE_MOODLE_STAGED_FILE_OPERATIONS.find(({ toolName, key }) => operation?.toolName === toolName && operation?.key === key) || null
    : null;
}

function privateCanvasCourseFileOperation(operation) {
  return operation?.provider === "canvas"
    && operation?.toolName === PRIVATE_CANVAS_COURSE_FILE_TOOL
    && operation?.key === PRIVATE_CANVAS_COURSE_FILE_OPERATION_KEY
    && operation?.service === "canvas_file_transfer";
}

function privateCanvasCourseFileCommand(command) {
  return command?.kind === "invoke_write"
    && command?.toolName === PRIVATE_CANVAS_COURSE_FILE_TOOL
    && command?.operationKey === PRIVATE_CANVAS_COURSE_FILE_OPERATION_KEY
    ? PRIVATE_CANVAS_COURSE_FILE_OPERATION
    : null;
}

function privateCanvasNewQuizHotSpotOperation(operation) {
  return operation?.provider === "canvas"
    && operation?.toolName === PRIVATE_CANVAS_HOT_SPOT_TOOL
    && operation?.key === PRIVATE_CANVAS_HOT_SPOT_OPERATION_KEY
    && operation?.service === "canvas_new_quiz_hot_spot";
}

function privateCanvasNewQuizHotSpotCommand(command) {
  return command?.kind === "invoke_write"
    && command?.toolName === PRIVATE_CANVAS_HOT_SPOT_TOOL
    && command?.operationKey === PRIVATE_CANVAS_HOT_SPOT_OPERATION_KEY
    ? PRIVATE_CANVAS_HOT_SPOT_OPERATION
    : null;
}

function privateMoodleEnrolmentCandidateCommand(command) {
  return command?.kind === "invoke_read"
    && command?.toolName === PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL
    && command?.operationKey === PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION_KEY
    ? PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION
    : null;
}

async function privateMoodleAttachment(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some((key) => !["schema", "handle", "manifest", "bytes_base64"].includes(key))
    || value.schema !== "morrow.private-file-attachment.v1"
    || typeof value.handle !== "string" || !/^file:[A-Za-z0-9_.:-]{1,160}$/.test(value.handle)
    || typeof value.bytes_base64 !== "string" || value.bytes_base64.length < 4 || value.bytes_base64.length > MAX_PRIVATE_FILE_BASE64_BYTES
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.bytes_base64)
    || !value.manifest || typeof value.manifest !== "object" || Array.isArray(value.manifest)
    || Object.keys(value.manifest).some((key) => !["filename", "size_bytes", "sha256"].includes(key))) return null;
  const manifest = {
    filename: privateFilename(value.manifest.filename),
    size_bytes: value.manifest.size_bytes,
    sha256: value.manifest.sha256,
  };
  if (!manifest.filename || !Number.isSafeInteger(manifest.size_bytes) || manifest.size_bytes < 1 || manifest.size_bytes > MAX_PRIVATE_FILE_BYTES
    || typeof manifest.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(manifest.sha256)) return null;
  let binary;
  try { binary = atob(value.bytes_base64); } catch { return null; }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (bytes.byteLength !== manifest.size_bytes || bytes.byteLength > MAX_PRIVATE_FILE_BYTES) return null;
  try {
    if (await sha256Bytes(bytes) !== manifest.sha256) return null;
  } catch { return null; }
  return {
    schema: "morrow.private-file-attachment.v1",
    handle: value.handle,
    manifest,
    bytes_base64: value.bytes_base64,
  };
}

async function privateMoodleAttachments(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8) return null;
  const attachments = [];
  for (const entry of value) {
    const attachment = await privateMoodleAttachment(entry);
    if (!attachment) return null;
    attachments.push(attachment);
  }
  if (attachments.reduce((total, attachment) => total + attachment.manifest.size_bytes, 0) > MAX_PRIVATE_FILE_BYTES
    || new Set(attachments.map((attachment) => attachment.handle)).size !== attachments.length
    || new Set(attachments.map((attachment) => attachment.manifest.filename)).size !== attachments.length) return null;
  return attachments;
}

async function privateCanvasAttachment(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some((key) => !["schema", "handle", "manifest", "bytes_base64", "content_type"].includes(key))
    || value.schema !== "morrow.private-file-attachment.v1"
    || typeof value.handle !== "string" || !/^file:[A-Za-z0-9_.:-]{1,160}$/.test(value.handle)
    || typeof value.content_type !== "string" || !/^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/.test(value.content_type)
    || typeof value.bytes_base64 !== "string" || value.bytes_base64.length < 4 || value.bytes_base64.length > MAX_PRIVATE_FILE_BASE64_BYTES
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.bytes_base64)
    || !value.manifest || typeof value.manifest !== "object" || Array.isArray(value.manifest)
    || Object.keys(value.manifest).some((key) => !["filename", "size_bytes", "sha256"].includes(key))) return null;
  const manifest = {
    filename: privateFilename(value.manifest.filename),
    size_bytes: value.manifest.size_bytes,
    sha256: value.manifest.sha256,
  };
  if (!manifest.filename || !Number.isSafeInteger(manifest.size_bytes) || manifest.size_bytes < 1 || manifest.size_bytes > MAX_PRIVATE_FILE_BYTES
    || typeof manifest.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(manifest.sha256)) return null;
  let binary;
  try { binary = atob(value.bytes_base64); } catch { return null; }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (bytes.byteLength !== manifest.size_bytes || bytes.byteLength > MAX_PRIVATE_FILE_BYTES) return null;
  try {
    if (await sha256Bytes(bytes) !== manifest.sha256) return null;
  } catch { return null; }
  return {
    schema: "morrow.private-file-attachment.v1",
    handle: value.handle,
    manifest,
    bytes_base64: value.bytes_base64,
    content_type: value.content_type,
  };
}

function privateMoodleAttachmentMatches(argumentsValue, attachment, argumentNames) {
  if (!argumentsValue || typeof argumentsValue !== "object" || Array.isArray(argumentsValue)
    || Object.keys(argumentsValue).length !== argumentNames.length
    || argumentNames.some((key) => !Object.hasOwn(argumentsValue, key))) return false;
  return argumentNames.filter((key) => key.endsWith("_id")).every((key) => decimalId(argumentsValue[key]) !== "")
    && (!argumentNames.includes("name") || (typeof argumentsValue.name === "string" && argumentsValue.name.length >= 1 && argumentsValue.name.length <= 1333))
    && argumentsValue.filename === attachment.manifest.filename
    && argumentsValue.size_bytes === attachment.manifest.size_bytes
    && argumentsValue.sha256 === attachment.manifest.sha256
    && typeof argumentsValue.expected_digest === "string" && /^[a-f0-9]{64}$/.test(argumentsValue.expected_digest);
}

function privateMoodleAttachmentsMatch(argumentsValue, attachments, argumentNames) {
  if (!argumentsValue || typeof argumentsValue !== "object" || Array.isArray(argumentsValue)
    || Object.keys(argumentsValue).length !== argumentNames.length
    || argumentNames.some((key) => !Object.hasOwn(argumentsValue, key))
    || !Array.isArray(argumentsValue.files) || argumentsValue.files.length !== attachments.length
    || typeof argumentsValue.folder_path !== "string" || !/^\/(?:[^\\/]+\/)*$/.test(argumentsValue.folder_path)
    || !argumentNames.filter((key) => key.endsWith("_id")).every((key) => decimalId(argumentsValue[key]) !== "")
    || typeof argumentsValue.expected_digest !== "string" || !/^[a-f0-9]{64}$/.test(argumentsValue.expected_digest)) return false;
  return argumentsValue.files.every((file, index) => file && typeof file === "object" && !Array.isArray(file)
    && Object.keys(file).length === 3
    && file.filename === attachments[index]?.manifest.filename
    && file.size_bytes === attachments[index]?.manifest.size_bytes
    && file.sha256 === attachments[index]?.manifest.sha256);
}

function privateCanvasAttachmentMatches(argumentsValue, attachment) {
  if (!argumentsValue || typeof argumentsValue !== "object" || Array.isArray(argumentsValue)
    || Object.keys(argumentsValue).length !== PRIVATE_CANVAS_COURSE_FILE_ARGUMENTS.length
    || PRIVATE_CANVAS_COURSE_FILE_ARGUMENTS.some((key) => !Object.hasOwn(argumentsValue, key))) return false;
  return decimalId(argumentsValue.course_id) !== "" && typeof argumentsValue.upload_tool === "string"
    && argumentsValue.filename === attachment.manifest.filename
    && argumentsValue.size_bytes === attachment.manifest.size_bytes
    && argumentsValue.sha256 === attachment.manifest.sha256
    && argumentsValue.content_type === attachment.content_type;
}

/**
 * The reviewed Hot Spot arguments and the staged image are checked against each
 * other here, before anything is read or sent. The question must still be the
 * template a person approved, with no image URL of its own: Morrow puts the
 * unsigned Canvas URL in only after Canvas confirms the upload.
 */
function privateCanvasHotSpotAttachmentMatches(argumentsValue, attachment) {
  if (!argumentsValue || typeof argumentsValue !== "object" || Array.isArray(argumentsValue)
    || Object.keys(argumentsValue).length !== PRIVATE_CANVAS_HOT_SPOT_ARGUMENTS.length
    || PRIVATE_CANVAS_HOT_SPOT_ARGUMENTS.some((key) => !Object.hasOwn(argumentsValue, key))) return false;
  const item = argumentsValue.item;
  const entry = item && typeof item === "object" && !Array.isArray(item) ? item.entry : null;
  const interaction = entry && typeof entry === "object" && !Array.isArray(entry) ? entry.interaction_data : null;
  return decimalId(argumentsValue.course_id) !== "" && decimalId(argumentsValue.assignment_id) !== ""
    && item?.entry_type === "Item" && entry?.interaction_type_slug === "hot-spot"
    && Boolean(interaction) && typeof interaction === "object" && !Array.isArray(interaction)
    && !Object.hasOwn(interaction, "image_url")
    && typeof argumentsValue.before_items_sha256 === "string" && /^[a-f0-9]{64}$/.test(argumentsValue.before_items_sha256)
    && typeof argumentsValue.payload_sha256 === "string" && /^[a-f0-9]{64}$/.test(argumentsValue.payload_sha256)
    && argumentsValue.filename === attachment.manifest.filename
    && argumentsValue.size_bytes === attachment.manifest.size_bytes
    && argumentsValue.sha256 === attachment.manifest.sha256
    && argumentsValue.content_type === attachment.content_type
    && PRIVATE_CANVAS_HOT_SPOT_CONTENT_TYPES.includes(argumentsValue.content_type);
}

function anchorForBinding(binding, anchors) {
  return storedAnchors(anchors).find((anchor) => anchor.siteAnchorId === binding.siteAnchorId) || null;
}

function materializeBinding(binding, anchor) {
  return anchor
    ? { ...binding, tabId: anchor.tabId, ...(anchor.moodleVersion ? { moodleVersion: anchor.moodleVersion } : {}) }
    : binding;
}

async function editPermissionFor(binding, stored, api) {
  const permission = storedPolicies(stored.editPolicies)[binding.sourceBindingId];
  if (!permission) return null;
  return await validEditPermission({ permission, binding, catalogDigest: api.catalogDigest, operations: catalogOperations() });
}

// A course the person connects for the first time starts in Edit with the default categories. A
// course with a recorded revision was set before, by the person or by an earlier Morrow, so it keeps
// that state: this never widens a course that is in Plan. Account access does not use this: it can
// add thousands of courses no one chose one by one, and a full grant per course does not scale.
async function defaultEditPermission(binding, catalogDigest, priorRevision) {
  if (priorRevision > 0) return null;
  const operations = catalogOperations();
  const enabledCategories = defaultEditCategoryIds(categoriesForBinding(binding, operations));
  if (!enabledCategories.length) return null;
  try {
    return await createEditPermission({ binding, catalogDigest, revision: 1, enabledCategories, operations });
  } catch {
    return null;
  }
}

function recordedPolicyRevision(sourceBindingId, policies, revisions) {
  return Math.max(
    Number.isSafeInteger(revisions[sourceBindingId]) ? revisions[sourceBindingId] : 0,
    Number.isSafeInteger(policies[sourceBindingId]?.revision) ? policies[sourceBindingId].revision : 0,
  );
}

// Revisions are keyed by site anchor, and pairing the same account again makes a new anchor whose
// id keeps the same provider and account digest prefix. A course set before under any anchor of
// this account, including one disconnected before the account was paired again, keeps Plan.
function courseHistoryRevision(anchor, courseId, policies, revisions) {
  const account = `${anchor.siteAnchorId.split(":").slice(0, 2).join(":")}:`;
  const course = `:c${courseId}`;
  let revision = 0;
  for (const sourceBindingId of new Set([...Object.keys(revisions), ...Object.keys(policies)])) {
    if (sourceBindingId.startsWith(account) && sourceBindingId.endsWith(course)) {
      revision = Math.max(revision, recordedPolicyRevision(sourceBindingId, policies, revisions));
    }
  }
  return revision;
}

function stalePermissionSummary(permission, binding, catalogDigest, operations) {
  if (!permission || typeof permission !== "object") return null;
  const available = new Set(categoriesForBinding(binding, operations).filter((category) => category.availability === "edit").map((category) => category.id));
  const expiresAt = Number.isSafeInteger(permission?.expiresAt) ? permission.expiresAt : undefined;
  const expired = expiresAt !== undefined && expiresAt <= Date.now();
  if (!permission || typeof permission !== "object" || permission.schema !== EDIT_PERMISSION_SCHEMA
    || permission.sourceBindingId !== binding.sourceBindingId || !Number.isSafeInteger(permission.revision) || permission.revision < 1
    || !/^[0-9a-f]{64}$/.test(permission.catalogDigest || "") || (permission.catalogDigest === catalogDigest && !expired)
    || !Array.isArray(permission.enabledCategories) || !permission.enabledCategories.length
    || new Set(permission.enabledCategories).size !== permission.enabledCategories.length
    || permission.enabledCategories.some((category) => typeof category !== "string" || !available.has(category))) return null;
  return {
    schema: permission.schema,
    revision: permission.revision,
    catalogDigest: permission.catalogDigest,
    sourceBindingId: permission.sourceBindingId,
    ...(expiresAt === undefined ? {} : { expiresAt }),
  };
}

function sameSitePrincipal(left, right) {
  return left.provider === right.provider
    && left.origin === right.origin
    && (left.siteUrl || "") === (right.siteUrl || "")
    && left.principalFingerprint === right.principalFingerprint;
}

function firstCourseReadMatchesBinding(receipt, binding) {
  return receipt?.schema === FIRST_COURSE_READ_SCHEMA
    && receipt.provider === binding.provider
    && receipt.origin === binding.origin
    && receipt.courseId === String(binding.courseId || "")
    && receipt.sourceBindingId === binding.sourceBindingId
    && receipt.principalFingerprint === binding.principalFingerprint
    && receipt.sessionGeneration === binding.sessionGeneration
    && Number.isSafeInteger(receipt.at)
    && receipt.at > 0;
}

async function publicBindings({ lease = null } = {}) {
  const api = await catalog();
  const stored = await storage();
  const anchors = storedAnchors(stored.siteAnchors);
  const policies = storedPolicies(stored.editPolicies);
  const revisions = storedPolicyRevisions(stored.editPolicyRevisions);
  const verified = new Map(await Promise.all(anchors.map(async (anchor) => [anchor.siteAnchorId, await siteAnchorMatches(anchor, { lease })])));
  return await Promise.all((stored.bindings || []).map(async ({ principalId: _principalId, siteAnchorId: _siteAnchorId, ...binding }) => {
    const anchor = anchorForBinding({ ...binding, siteAnchorId: _siteAnchorId }, anchors);
    const privateBinding = materializeBinding({ ...binding, siteAnchorId: _siteAnchorId, principalId: _principalId }, anchor);
    const editPermission = await editPermissionFor(privateBinding, stored, api);
    const editPolicyRevision = Math.max(Number.isSafeInteger(revisions[binding.sourceBindingId]) ? revisions[binding.sourceBindingId] : 0, Number.isSafeInteger(policies[binding.sourceBindingId]?.revision) ? policies[binding.sourceBindingId].revision : 0);
    const runtimeVerified = binding.runtimeVerified && verified.get(_siteAnchorId) === true;
    return {
      ...binding,
      catalogDigest: api.catalogDigest,
      editPolicyRevision,
      editOptionsAvailable: true,
      ...(editPermission ? { editPermission: editPermissionSummary(editPermission) } : {}),
      ...(runtimeVerified && firstCourseReadMatchesBinding(stored.firstCourseRead, privateBinding)
        ? { firstReadCompleted: true }
        : {}),
      runtimeVerified,
    };
  }));
}

/**
 * The live Canvas profile a tab reports, or null when no page answers. A single probe and the
 * silent sign-in wait share it: the wait also needs the account id, to tell a tab that is not
 * signed in yet from one signed in as a different account, which can never recover.
 */
async function canvasTabProfile(tabId, origin) {
  try {
    await wakeAnchorTab(tabId).catch(() => undefined);
    const existing = await chrome.tabs.sendMessage(tabId, { type: "morrow_canvas_probe" }, { frameId: 0 }).catch(() => null);
    if (existing?.ok === true && existing.profile?.origin === origin) return existing.profile;
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ["src/canvas-content.js"] });
    const probe = await chrome.tabs.sendMessage(tabId, { type: "morrow_canvas_probe" }, { frameId: 0 });
    return probe?.ok === true && probe.profile?.origin === origin ? probe.profile : null;
  } catch {
    return null;
  }
}

/**
 * The Moodle release a paired site reported at pairing, or one read now for an
 * anchor saved before Morrow recorded it. The read is cached for this worker
 * session, so a batch of 5.0-only routes asks the page once.
 */
async function moodleVersionForBinding(binding, { fresh = false } = {}) {
  if (binding?.provider !== "moodle") return null;
  const cacheKey = binding.siteAnchorId || `${binding.origin}\0${binding.principalId}`;
  if (!fresh) {
    if (binding.moodleVersion && Number.isInteger(binding.moodleVersion.major)) return binding.moodleVersion;
    if (moodleVersionCache.has(cacheKey)) return moodleVersionCache.get(cacheKey);
  }
  await wakeAnchorTab(binding.tabId).catch(() => undefined);
  const [probe] = await chrome.scripting.executeScript({
    target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleInPage,
    args: [JSON.stringify({ mode: "probe" })],
  }).catch(() => []);
  const version = moodleSiteVersion(probe?.result?.release);
  if (version) moodleVersionCache.set(cacheKey, version);
  return version;
}

/**
 * The refusal a 5.0-only Moodle route gets on an older site, or null to run it. A version cached
 * at pairing can predate a Moodle upgrade, so one live probe runs before a refusal is kept.
 */
async function moodleVersionProblem(binding, operation) {
  if (operation.provider !== "moodle" || !moodleFiveOnlyOperation(operation)) return null;
  const cached = await moodleVersionForBinding(binding);
  if (!moodleVersionRefusal(operation, cached)) return null;
  const refreshed = await moodleVersionForBinding(binding, { fresh: true });
  const refusal = moodleVersionRefusal(operation, refreshed || cached);
  return refusal ? problem("moodle_version_requires_five", refusal, false, "moodle_version_requires_five") : null;
}

/** One probe: it injects into the course tab and waits for the page to name its signed-in account. */
async function probeSiteAnchor(anchor, tab) {
  await wakeAnchorTab(anchor.tabId).catch(() => undefined);
  const url = new URL(tab.url);
  if (anchor.provider === "moodle") {
    if (url.origin !== anchor.origin) return false;
    const [probe] = await chrome.scripting.executeScript({ target: { tabId: anchor.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleInPage, args: [JSON.stringify({ mode: "probe" })] }).catch(() => []);
    const profile = probe?.result?.profile;
    return probe?.result?.ok === true && profile?.siteUrl === anchor.siteUrl && profile.principalId === anchor.principalId;
  }
  if (anchor.provider !== "canvas" || url.origin !== anchor.origin) return false;
  const profile = await canvasTabProfile(anchor.tabId, anchor.origin);
  return profile?.id === anchor.principalId;
}

/**
 * Every command used to pay for its own probe, so a batch of reads against one course site ran one
 * page round trip each and one navigation in that tab failed all of them. This keeps a match for
 * ANCHOR_VERIFICATION_TTL_MS and shares one in-flight probe between callers that arrive together.
 *
 * The rules the cache keeps, in order:
 * - The tab is read every time. A closed tab is refused here, before any probe.
 * - A kept match belongs to one exact tab URL. A different URL probes again.
 * - A refusal is never kept. The next caller probes again.
 * - Every write asks with `fresh`, so the fence immediately before a change is one live probe.
 */
function sameAnchorOrigin(anchor, url) {
  try { return new URL(url).origin === anchor?.origin; } catch { return false; }
}

/**
 * A course connection is anchored to the tab that proved its signed-in account. Chrome gives every
 * tab a new id when it restarts, and a person may close that tab and open the course again. Another
 * open tab on the same site is an equal proof when the page names the same signed-in account, so
 * the anchor moves to that tab instead of leaving every course connection unverified.
 */
async function reattachSiteAnchor(anchor, lease = null) {
  const authorityGeneration = state.courseDataAuthorityGeneration;
  if (!anchor?.origin || !anchor.siteAnchorId || !await courseDataAuthorityCurrent(authorityGeneration)) return null;
  const candidates = await chrome.tabs.query({ url: `${new URL(anchor.origin).origin}/*` }).catch(() => []);
  const ordered = [...(Array.isArray(candidates) ? candidates : [])]
    .filter((candidate) => Number.isInteger(candidate?.id) && sameAnchorOrigin(anchor, candidate.url))
    .sort((left, right) => Number(right.active === true) - Number(left.active === true));
  for (const candidate of ordered) {
    const moved = { ...anchor, tabId: candidate.id };
    if (!await probeSiteAnchor(moved, candidate).catch(() => false)) continue;
    const saved = await storageMutationWithin(lease, async () => {
      if (!await courseDataAuthorityCurrent(authorityGeneration)) return null;
      const stored = await storage();
      const anchors = storedAnchors(stored.siteAnchors);
      const index = anchors.findIndex((entry) => entry.siteAnchorId === anchor.siteAnchorId
        && sameSitePrincipal(entry, anchor) && entry.principalId === anchor.principalId
        && entry.sessionGeneration === anchor.sessionGeneration);
      if (index < 0) return null;
      const next = { ...anchors[index], tabId: candidate.id };
      await chrome.storage.local.set({ siteAnchors: anchors.map((entry, position) => position === index ? next : entry) });
      return next;
    });
    if (!saved) return null;
    await holdAnchorTab(saved.tabId);
    return { anchor: saved, tab: candidate };
  }
  return null;
}

async function siteAnchorMatches(anchor, { fresh = false, lease = null } = {}) {
  const siteAnchorId = anchor?.siteAnchorId;
  let originPermission;
  try { originPermission = permissionPattern(anchor?.origin); } catch { return false; }
  if (!await chrome.permissions.contains({ origins: [originPermission] }).catch(() => false)) {
    anchorVerifications.delete(siteAnchorId);
    return false;
  }
  let tab = await chrome.tabs.get(anchor?.tabId).catch(() => null);
  if (!tab?.url || !sameAnchorOrigin(anchor, tab.url)) {
    const reattached = await reattachSiteAnchor(anchor, lease);
    if (!reattached) {
      anchorVerifications.delete(siteAnchorId);
      return false;
    }
    // Callers route the next command through the anchor they passed, so it moves with the proof.
    anchor.tabId = reattached.anchor.tabId;
    tab = reattached.tab;
  }
  const kept = anchorVerifications.get(siteAnchorId);
  if (kept && kept.url !== tab.url) anchorVerifications.delete(siteAnchorId);
  else if (!fresh && kept) {
    if (kept.probe) return await kept.probe;
    if (kept.matchedAt + ANCHOR_VERIFICATION_TTL_MS > Date.now()) return true;
  }
  const probe = (async () => {
    if (await probeSiteAnchor(anchor, tab).catch(() => false)) return true;
    const reattached = await reattachSiteAnchor(anchor, lease);
    if (!reattached) return false;
    anchor.tabId = reattached.anchor.tabId;
    tab = reattached.tab;
    return true;
  })();
  const entry = { tabId: tab.id, url: tab.url, probe, matchedAt: 0 };
  anchorVerifications.set(siteAnchorId, entry);
  const matched = await probe;
  if (anchorVerifications.get(siteAnchorId) !== entry) return matched;
  if (matched) anchorVerifications.set(siteAnchorId, { tabId: tab.id, url: tab.url, probe: null, matchedAt: Date.now() });
  else anchorVerifications.delete(siteAnchorId);
  return matched;
}

function forgetSiteAnchorVerification(siteAnchorId) {
  anchorVerifications.delete(siteAnchorId);
}

function forgetTabSiteAnchorVerifications(tabId) {
  for (const [siteAnchorId, entry] of anchorVerifications) {
    if (entry.tabId === tabId) anchorVerifications.delete(siteAnchorId);
  }
}

/**
 * WI-1.3. A count of reviews wins over Edit, because a wait for the person's decision is the more
 * urgent state. `state.reviewsWaiting` does not exist before R2 (WI-2.4 sets it); it reads as 0
 * until then, so this always falls through to the Edit check.
 */
async function refreshBadge() {
  // chrome.action is optional here, not because a real Bridge ever lacks it (the manifest declares
  // it), but because a harness that loads this module for an unrelated behavior, as
  // extension-lifecycle-authority.test.mjs does, does not stub every Chrome namespace this file
  // touches. Same reasoning as the existing chrome.permissions.onRemoved?. and
  // chrome.webNavigation?. above.
  const reviewsWaiting = Number.isSafeInteger(state.reviewsWaiting) ? state.reviewsWaiting : 0;
  const unresolvedWaiting = Number.isSafeInteger(state.unresolvedWaiting) ? state.unresolvedWaiting : 0;
  const waiting = reviewsWaiting + unresolvedWaiting;
  if (waiting > 0) {
    await chrome.alarms.clear(BADGE_ALARM_NAME);
    await chrome.action?.setBadgeText({ text: String(Math.min(waiting, 99)) });
    await chrome.action?.setBadgeBackgroundColor({ color: BADGE_ACTION_COLOR });
    const title = reviewsWaiting === 0 && unresolvedWaiting > 0
      ? `Morrow Bridge. ${unresolvedWaiting} change${unresolvedWaiting === 1 ? "" : "s"} ${unresolvedWaiting === 1 ? "needs" : "need"} checking.`
      : `Morrow Bridge. ${waiting} review${waiting === 1 ? "" : "s"} ${waiting === 1 ? "waits" : "wait"}.`;
    await chrome.action?.setTitle({ title });
    return;
  }
  const stored = await storage();
  const api = await catalog();
  const policies = storedPolicies(stored.editPolicies);
  const operations = catalogOperations();
  let editCount = 0;
  let earliestExpiresAt = null;
  for (const binding of stored.bindings || []) {
    const permission = await validEditPermission({ permission: policies[binding.sourceBindingId], binding, catalogDigest: api.catalogDigest, operations });
    if (!permission) continue;
    editCount += 1;
    if (Number.isSafeInteger(permission.expiresAt) && (earliestExpiresAt === null || permission.expiresAt < earliestExpiresAt)) {
      earliestExpiresAt = permission.expiresAt;
    }
  }
  await chrome.action?.setBadgeText({ text: editCount > 0 ? "ON" : "" });
  if (editCount > 0) await chrome.action?.setBadgeBackgroundColor({ color: BADGE_ACTION_COLOR });
  await chrome.action?.setTitle({
    title: editCount === 0
      ? "Morrow Bridge"
      : `Morrow Bridge. Morrow can change ${editCount} course${editCount === 1 ? "" : "s"} with no review.`,
  });
  // Only a grant saved while Edit was timed has an end time. The alarm refreshes the badge when that
  // grant lapses to Plan.
  if (earliestExpiresAt === null) await chrome.alarms.clear(BADGE_ALARM_NAME);
  else await chrome.alarms.create(BADGE_ALARM_NAME, { when: earliestExpiresAt });
}

let bindingPublication = 0;

function* bindingMessages(bindings, generation) {
  const syncId = crypto.randomUUID();
  let part = 0;
  let records = [];
  let bytes = 0;
  const message = (complete) => JSON.stringify({ schema: "morrow.bridge.bindings.v1", protocolVersion: PROTOCOL_VERSION, generation, syncId, part, complete, bindings: records, sentAt: Date.now() });
  for (const binding of bindings) {
    const size = new TextEncoder().encode(JSON.stringify(binding)).byteLength;
    if (records.length && bytes + size > MAX_BRIDGE_MESSAGE_BYTES / 4) {
      yield message(false);
      part += 1;
      records = [];
      bytes = 0;
    }
    records.push(binding);
    bytes += size + 1;
  }
  yield message(true);
}

async function publishBindings({ lease = null } = {}) {
  const publication = ++bindingPublication;
  const authorityGeneration = state.courseDataAuthorityGeneration;
  if (!await courseDataAuthorityCurrent(authorityGeneration)) return;
  const socket = state.socket;
  const bridgeGeneration = state.generation;
  const bindings = await publicBindings({ lease });
  if (!await courseDataAuthorityCurrent(authorityGeneration)) return;
  if (state.socket === socket && socket?.readyState === WebSocket.OPEN && bridgeGeneration > 0 && state.generation === bridgeGeneration) {
    for (const message of bindingMessages(bindings, bridgeGeneration)) {
      const deadline = Date.now() + 30_000;
      while (socket.bufferedAmount > MAX_BRIDGE_MESSAGE_BYTES && Date.now() < deadline && socket.readyState === WebSocket.OPEN && publication === bindingPublication) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      if (!await courseDataAuthorityCurrent(authorityGeneration)
        || publication !== bindingPublication || state.socket !== socket || socket.readyState !== WebSocket.OPEN || state.generation !== bridgeGeneration) return;
      if (socket.bufferedAmount > MAX_BRIDGE_MESSAGE_BYTES || new TextEncoder().encode(message).byteLength > MAX_BRIDGE_MESSAGE_BYTES) {
        socket.close(1011, "bindings_transfer_failed");
        return;
      }
      socket.send(message);
    }
  }
  void chrome.runtime.sendMessage({ type: "morrow_bridge_status_changed" }).catch(() => undefined);
  await refreshBadge();
}

// Chrome reports this when the tab closes and when it moves to another address. Either ends what a
// kept match proved, so it is dropped before the state below it is published.
//
// A tab that was not its anchor's tab can become the signed-in tab too. The common case is a school
// that signs in through an identity provider: "Open Canvas" creates a tab, that tab leaves for the
// provider, and the provider posts the assertion back to the Canvas address. The tab is then on the
// site but is not the tab the anchor last named, so publishing only for `anchor.tabId` would leave
// every course closed until another event arrived. For that tab Morrow publishes once, after the
// load completes, and only while an anchor on its origin is still unverified. A teacher browsing
// every other Canvas page in a second tab then sends nothing: its anchor is already proved, so the
// same second publish on every navigation is dropped. A tab that is its anchor's tab still
// publishes on every event, because a navigation there is the one that can invalidate the proof.
async function canvasTabChanged(tabId) {
  const change = arguments.length > 1 ? arguments[1] : null;
  if (!await courseDataConsentAccepted()) return;
  forgetTabSiteAnchorVerifications(tabId);
  const { siteAnchors = [] } = await storage();
  const anchors = storedAnchors(siteAnchors);
  if (anchors.some((anchor) => anchor.tabId === tabId)) {
    await publishBindings();
    return;
  }
  if (!change || change.status !== "complete") return;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.url) return;
  const unverified = anchors.some((anchor) => {
    if (!sameAnchorOrigin(anchor, tab.url)) return false;
    const kept = anchorVerifications.get(anchor.siteAnchorId);
    return !(kept && kept.probe === null && Number.isSafeInteger(kept.matchedAt) && kept.matchedAt > 0);
  });
  if (unverified) await publishBindings();
}

async function publicSiteAnchors(stored) {
  return await Promise.all(storedAnchors(stored.siteAnchors).map(async (anchor) => ({
    siteAnchorId: anchor.siteAnchorId,
    provider: anchor.provider,
    origin: anchor.origin,
    ...(anchor.siteUrl ? { siteUrl: anchor.siteUrl } : {}),
    principalId: anchor.principalId,
    sessionGeneration: anchor.sessionGeneration,
    runtimeVerified: await siteAnchorMatches(anchor),
    lastSeenAt: anchor.lastSeenAt,
  })));
}

function settingsSender(sender) {
  return sender?.id === chrome.runtime.id && sender.url === chrome.runtime.getURL("settings/settings.html");
}

// The popup reads Edit status and can return a course to Plan. Returning to Plan only removes
// access, so it is safe from the popup; every grant, save and course read stays with settings.
function popupSender(sender) {
  return sender?.id === chrome.runtime.id && sender.url === chrome.runtime.getURL("popup/popup.html");
}

// Pairing starts only from Pair Morrow in the popup or the setup guide, the Bridge's own pages
// where the person selects it. A content script in a course or review tab cannot start one.
function pairingSender(sender) {
  return popupSender(sender) || (sender?.id === chrome.runtime.id && sender.url === chrome.runtime.getURL(SETUP_GUIDE_PATH));
}

const POPUP_EDIT_POLICY_MESSAGES = new Set(["morrow_edit_policy_status", "morrow_edit_policy_revoke"]);

function policyCode(error) {
  const code = String(error?.message || "");
  return /^(?:edit_policy|course_discovery|course_selection)_[a-z_]+$/.test(code)
    || code === "binding_limit_reached" || code === "connector_catalog_invalid" || code === "course_data_consent_required" || code === "course_access_account_scope"
    ? code
    : "edit_policy_failed";
}

// A Private Chat send that fails reaches the drawer as the state that names its one next step:
// reopen the course, keep it open while Morrow reads the class list again, fix the student list or
// the message, or ask the assistant to start Private Chat again. connector/extension/src/
// bridge-problem-copy.js explains each code this returns.
const PRIVATE_CHAT_SEND_CODES = Object.freeze({
  course_data_consent_required: "course_data_consent_required",
  private_chat_course_unavailable: "private_chat_course_unavailable",
  private_chat_scope_change_refused: "private_chat_scope_change_refused",
  private_chat_roster_unavailable: "private_chat_roster_incomplete",
  private_chat_roster_incomplete: "private_chat_roster_incomplete",
  protected_request_course_missing: "private_chat_roster_incomplete",
  protected_request_roster_stale: "private_chat_roster_incomplete",
  protected_request_roster_incomplete: "private_chat_roster_incomplete",
  protected_request_roster_invalid: "private_chat_roster_incomplete",
  protected_request_roster_duplicate: "private_chat_roster_incomplete",
  protected_request_roster_history_invalid: "private_chat_roster_incomplete",
  protected_request_roster_history_mismatch: "private_chat_roster_incomplete",
  protected_request_roster_history_conflict: "private_chat_roster_incomplete",
  private_chat_start_required: "private_chat_exchange_changed",
  private_chat_exchange_changed: "private_chat_exchange_changed",
  private_chat_closed: "private_chat_exchange_changed",
  private_chat_labels_unavailable: "private_chat_labels_unavailable",
  private_chat_labels_invalid: "private_chat_exchange_changed",
  protected_request_identifier_unknown: "protected_request_identifier_unknown",
  protected_request_identifier_ambiguous: "protected_request_identifier_ambiguous",
  protected_request_assertion_missing: "protected_request_assertion_missing",
  protected_request_existing_label_refused: "protected_request_existing_label_refused",
  private_chat_message_invalid: "private_chat_message_invalid",
  protected_request_invalid: "private_chat_message_invalid",
  protected_request_text_invalid: "private_chat_message_invalid",
  protected_request_identifiers_required: "private_chat_message_invalid",
  protected_request_identifier_invalid: "private_chat_message_invalid",
  protected_request_structured_invalid: "private_chat_message_invalid",
  protected_request_too_deep: "private_chat_message_invalid",
  protected_request_key_collision: "private_chat_message_invalid",
});

function privateChatCode(error) {
  const code = String(error?.message || "");
  return Object.hasOwn(PRIVATE_CHAT_SEND_CODES, code) ? PRIVATE_CHAT_SEND_CODES[code] : "private_chat_send_failed";
}

// Every page request answers with a stable code as well as a message, so the popup, the setup guide
// and Plan and Edit settings name one state and one next action through
// connector/extension/src/bridge-problem-copy.js. A failure that carries no code of its own is
// named bridge_request_failed rather than given an invented one.
function messageCode(error) {
  const code = String(error?.message || "");
  return /^[a-z][a-z0-9_]{2,80}$/.test(code) ? code : "bridge_request_failed";
}

async function editPolicyStatus(authorityGeneration = state.courseDataAuthorityGeneration, { includePrivateChat = true } = {}) {
  await requireCourseDataAuthority(authorityGeneration);
  const api = await catalog();
  await requireCourseDataAuthority(authorityGeneration);
  const stored = await storage();
  const published = new Map((await publicBindings()).map((binding) => [binding.sourceBindingId, binding]));
  const siteAnchors = await publicSiteAnchors(stored);
  const defaultCategories = new Map();
  const defaultCategoriesFor = (binding) => {
    if (!defaultCategories.has(binding.provider)) defaultCategories.set(binding.provider, defaultEditCategoryIds(categoriesForBinding(binding, catalogOperations())));
    return defaultCategories.get(binding.provider);
  };
  const bindings = await Promise.all((stored.bindings || []).map(async (binding) => {
    const storedPermission = storedPolicies(stored.editPolicies)[binding.sourceBindingId];
    const staleEditPermission = stalePermissionSummary(storedPermission, binding, api.catalogDigest, catalogOperations());
    const current = published.get(binding.sourceBindingId);
    // The binding Morrow receives names its grant by digest only. Settings and the popup show which
    // actions the grant allows, so this status adds them from the stored grant that digest names.
    const enabledCategories = current?.editPermission && storedPermission?.scopeDigest === current.editPermission.scopeDigest
      && Array.isArray(storedPermission.enabledCategories) ? [...storedPermission.enabledCategories] : null;
    const defaults = enabledCategories ? defaultCategoriesFor(binding) : [];
    const allCourseEdits = defaults.length > 0 && enabledCategories.length === defaults.length && defaults.every((id) => enabledCategories.includes(id));
    return {
      sourceBindingId: binding.sourceBindingId,
      siteAnchorId: binding.siteAnchorId,
      provider: binding.provider,
      origin: binding.origin,
      ...(binding.siteUrl ? { siteUrl: binding.siteUrl } : {}),
      ...(binding.courseId ? { courseId: binding.courseId } : {}),
      ...(binding.courseName ? { courseName: binding.courseName } : {}),
      principalId: binding.principalId,
      sessionGeneration: binding.sessionGeneration,
      runtimeVerified: current?.runtimeVerified === true,
      editPolicyRevision: current?.editPolicyRevision || 0,
      editOptionsAvailable: current?.editOptionsAvailable === true,
      ...(current?.editPermission ? { editPermission: { ...current.editPermission, ...(enabledCategories ? { enabledCategories } : {}) } } : {}),
      ...(staleEditPermission ? { staleEditPermission: editPermissionSummary(staleEditPermission) } : {}),
      ...(allCourseEdits ? { allCourseEdits: true } : {}),
    };
  }));
  await requireCourseDataAuthority(authorityGeneration);
  const privateChat = includePrivateChat ? privateChatStatus() : undefined;
  state.privateChatAskAt = 0;
  return {
    catalogDigest: api.catalogDigest,
    courseAccessMode: stored.courseAccessMode === "account" ? "account" : "selected",
    siteAnchors,
    bindings,
    ...(privateChat ? { privateChat } : {}),
  };
}

function privateChatStatus() {
  const chat = state.privateChat;
  const askRequested = !chat && Number.isFinite(state.privateChatAskAt) && state.privateChatAskAt > 0
    && Date.now() - state.privateChatAskAt <= 60_000;
  return {
    schema: "morrow.private-chat.status.v1",
    ...(chat ? { sessionId: chat.sessionId } : {}),
    transportAvailable: Boolean(chat?.pending),
    waitingForMessage: Boolean(chat?.pending),
    askRequested,
    clients: chat ? [{ id: chat.sessionId, name: chat.assistantName }] : [],
    messages: chat ? chat.messages.map((message) => ({ ...message, parts: privateChatDisplayParts(message.text, chat.namesByLabel) })) : [],
    ...(chat?.sourceBindingId ? { sourceBindingId: chat.sourceBindingId, courseId: chat.courseId } : {}),
    code: chat?.pending ? "private_chat_ready" : chat ? "private_chat_sent" : "private_chat_start_required",
  };
}

/**
 * The educator's own view of a protected message: each label this chat assigned is
 * shown with the student's name. These parts go only to the Bridge's own settings
 * page. The assistant and the gateway receive the protected text alone.
 */
function privateChatDisplayParts(text, namesByLabel = {}) {
  const parts = [];
  let cursor = 0;
  for (const match of String(text).matchAll(/\bStudent A[1-9][0-9]*\b/gu)) {
    const name = Object.hasOwn(namesByLabel, match[0]) ? namesByLabel[match[0]] : null;
    if (!name) continue;
    if (match.index > cursor) parts.push({ text: text.slice(cursor, match.index) });
    parts.push({ name, label: match[0] });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts;
}

function notifyPrivateChatChanged() {
  void chrome.runtime.sendMessage({ type: "morrow_private_chat_changed" }).catch(() => undefined);
}

/** Opens the drawer from the popup or Courses & access without waiting for an assistant call. */
async function requestPrivateChat() {
  state.privateChatAskAt = Date.now();
  await chrome.runtime.openOptionsPage().catch(() => undefined);
  notifyPrivateChatChanged();
  return { status: "requested" };
}

const PRIVATE_CHAT_LABELS_KEY = "privateChatLabels";

/** The vault labels this Bridge learned from Morrow, by course and student platform id. */
function privateChatKnownLabels(sourceBindingId) {
  const byId = state.privateChatLabels[sourceBindingId];
  return byId && typeof byId === "object" && !Array.isArray(byId) ? byId : {};
}

function storePrivateChatLabels() {
  try {
    void chrome.storage?.session?.set?.({ [PRIVATE_CHAT_LABELS_KEY]: state.privateChatLabels });
  } catch {
    // The in-memory copy still serves this session.
  }
}

function rememberPrivateChatLabels(sourceBindingId, labelsById) {
  if (typeof sourceBindingId !== "string" || !labelsById || typeof labelsById !== "object" || Array.isArray(labelsById)) return;
  const existing = state.privateChatLabels[sourceBindingId] || {};
  state.privateChatLabels[sourceBindingId] = { ...existing, ...labelsById };
  storePrivateChatLabels();
}

function forgetPrivateChatLabels(sourceBindingId) {
  if (sourceBindingId === undefined) state.privateChatLabels = {};
  else delete state.privateChatLabels[sourceBindingId];
  storePrivateChatLabels();
}

async function hydratePrivateChatLabels() {
  try {
    const stored = await chrome.storage?.session?.get?.(PRIVATE_CHAT_LABELS_KEY);
    const value = stored?.[PRIVATE_CHAT_LABELS_KEY];
    if (value && typeof value === "object" && !Array.isArray(value)) state.privateChatLabels = { ...value, ...state.privateChatLabels };
  } catch {
    // A session without stored labels starts empty and learns them again from Morrow.
  }
}
void hydratePrivateChatLabels();

function clearPrivateChat({ answerPending = false, rememberClosed = false } = {}) {
  const chat = state.privateChat;
  state.privateChatPreviewRoster = null;
  if (!chat) {
    if (!rememberClosed) state.privateChatClosed = null;
    return;
  }
  state.privateChatClosed = rememberClosed
    ? { sessionId: chat.sessionId, assistantName: chat.assistantName, expiresAt: Date.now() + 10 * 60_000 }
    : null;
  if (chat.timer) clearTimeout(chat.timer);
  if (answerPending && chat.pending) {
    sendResult(chat.pending, true, { schema: "morrow.private-chat.exchange.v1", status: "closed" }, null);
  }
  chat.messages.splice(0, chat.messages.length);
  chat.previewRoster = null;
  for (const id of Object.keys(chat.labelsById || {})) delete chat.labelsById[id];
  for (const label of Object.keys(chat.namesByLabel || {})) delete chat.namesByLabel[label];
  if (chat.awaitingLabels) {
    clearTimeout(chat.awaitingLabels.timer);
    chat.awaitingLabels.reject(new Error("private_chat_closed"));
    chat.awaitingLabels = null;
  }
  state.privateChat = null;
  notifyPrivateChatChanged();
}

function privateChatCommandInput(command) {
  const value = command?.arguments;
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some((key) => !["schema", "sessionId", "assistantName", "action", "sourceBindingId", "courseId", "labelsById"].includes(key))
    || value.schema !== "morrow.private-chat.exchange.v1"
    || typeof value.sessionId !== "string" || !/^[A-Za-z0-9_.:@-]{8,160}$/.test(value.sessionId)
    || typeof value.assistantName !== "string" || !value.assistantName.trim() || value.assistantName.length > 200
    || !["listen", "labels"].includes(value.action)) return null;
  const hasScope = typeof value.sourceBindingId === "string" && /^[A-Za-z0-9_.:@-]{1,160}$/.test(value.sourceBindingId)
    && typeof value.courseId === "string" && /^[1-9][0-9]{0,18}$/.test(value.courseId);
  const labels = value.labelsById;
  if (value.action === "listen") {
    if (labels !== undefined || value.sourceBindingId !== undefined || value.courseId !== undefined) return null;
  } else if (!hasScope || !labels || typeof labels !== "object" || Array.isArray(labels)
    || Object.keys(labels).length > 500
    || Object.entries(labels).some(([id, label]) => !/^[A-Za-z0-9_.:@-]{1,160}$/.test(id) || typeof label !== "string" || !/^Student A[1-9][0-9]{0,6}$/.test(label))) return null;
  return {
    sessionId: value.sessionId,
    assistantName: value.assistantName.trim(),
    action: value.action,
    ...(labels === undefined ? {} : { labelsById: { ...labels } }),
    ...(hasScope ? { sourceBindingId: value.sourceBindingId, courseId: value.courseId } : {}),
  };
}

async function handlePrivateChatExchange(command) {
  const input = privateChatCommandInput(command);
  if (!input || command.generation !== state.generation || !Number.isSafeInteger(command.expiresAt) || command.expiresAt <= Date.now()) {
    sendResult(command, false, null, problem("private_chat_exchange_invalid", "Morrow could not validate this Private Chat exchange.", false));
    return;
  }
  const closed = state.privateChatClosed;
  if (closed && closed.expiresAt <= Date.now()) state.privateChatClosed = null;
  if (input.action !== "listen" && !state.privateChat && closed?.sessionId === input.sessionId
    && closed.assistantName === input.assistantName && closed.expiresAt > Date.now()) {
    state.privateChatClosed = null;
    sendResult(command, true, { schema: "morrow.private-chat.exchange.v1", status: "closed" }, null);
    return;
  }
  let chat = state.privateChat;
  if (input.action === "labels") {
    const awaiting = chat?.awaitingLabels;
    if (!chat || !awaiting || chat.pending || chat.sessionId !== input.sessionId || chat.assistantName !== input.assistantName
      || awaiting.sourceBindingId !== input.sourceBindingId || awaiting.courseId !== input.courseId) {
      sendResult(command, false, null, problem("private_chat_scope_changed", "The Private Chat assistant or course changed.", false));
      return;
    }
    chat.awaitingLabels = null;
    clearTimeout(awaiting.timer);
    const ids = Object.keys(input.labelsById).sort();
    if (ids.join("\n") !== [...awaiting.learnerIds].sort().join("\n")
      || new Set(Object.values(input.labelsById)).size !== ids.length) {
      sendResult(command, false, null, problem("private_chat_labels_invalid", "Morrow could not match the course labels to this message.", false));
      awaiting.reject(new Error("private_chat_labels_invalid"));
      clearPrivateChat();
      return;
    }
    awaiting.resolve({ command, labelsById: input.labelsById });
    rememberPrivateChatLabels(awaiting.sourceBindingId, input.labelsById);
  } else {
    if (chat && (chat.sessionId !== input.sessionId || chat.assistantName !== input.assistantName)) {
      // A session that is no longer waiting for a message is finished; a new call replaces it.
      if (chat.pending || chat.awaitingLabels) {
        sendResult(command, false, null, problem("private_chat_busy", "Another Private Chat is already open.", true));
        return;
      }
      clearPrivateChat();
      chat = null;
    }
    state.privateChatClosed = null;
    if (!chat) {
      chat = state.privateChat = { sessionId: input.sessionId, assistantName: input.assistantName, messages: [], labelsById: {}, namesByLabel: {}, awaitingLabels: null, pending: null, timer: null };
      // The teacher asked an assistant for this chat, and the assistant's tool description promises
      // the drawer opens. Chrome focuses an existing Settings tab or opens one.
      chrome.runtime.openOptionsPage().catch(() => {});
    }
  }
  if (chat.pending) {
    sendResult(command, false, null, problem("private_chat_exchange_pending", "Private Chat is already waiting for a message.", true));
    return;
  }
  chat.pending = command;
  chat.timer = setTimeout(() => {
    if (state.privateChat !== chat || chat.pending !== command) return;
    chat.pending = null;
    chat.timer = null;
    sendResult(command, false, null, problem("private_chat_wait_expired", "Private Chat stopped waiting before a message was sent.", true));
    notifyPrivateChatChanged();
  }, Math.max(1, command.expiresAt - Date.now()));
  notifyPrivateChatChanged();
}

function handleBridgeCancellation(message) {
  if (!message || message.schema !== "morrow.bridge.cancel.v1" || message.protocolVersion !== PROTOCOL_VERSION
    || Object.keys(message).some((key) => !["schema", "protocolVersion", "requestId", "operationId", "generation", "cancelledAt"].includes(key))
    || typeof message.requestId !== "string" || !/^[A-Za-z0-9_.:@-]{8,160}$/.test(message.requestId)
    || typeof message.operationId !== "string" || !/^[A-Za-z0-9_.:@-]{8,160}$/.test(message.operationId)
    || !Number.isSafeInteger(message.generation) || message.generation !== state.generation
    || !Number.isSafeInteger(message.cancelledAt)) return;
  const chatCommand = state.privateChat?.pending;
  if (chatCommand && chatCommand.requestId === message.requestId && chatCommand.operationId === message.operationId
    && chatCommand.generation === message.generation) {
    clearPrivateChat();
    sendResult(chatCommand, false, null, problem("bridge_request_cancelled", "The local Bridge request was cancelled.", true));
    return;
  }
  const active = state.bridgeCommands.get(message.requestId);
  const command = active?.command;
  if (!active || !command || command.operationId !== message.operationId || command.generation !== message.generation) return;
  active.cancelled = true;
  sendResult(command, false, null, command.kind === "invoke_write" && active.effectPossible
    ? problem("write_outcome_unknown", "The course change may have started before cancellation. Check the existing target before another change.", false)
    : problem("request_cancelled_before_dispatch", "Morrow cancelled this request before the provider change started.", true));
}

async function privateChatRoster(binding, expiresAt, authorityGeneration) {
  if (!await courseDataAuthorityCurrent(authorityGeneration)) throw new Error("course_data_consent_required");
  await catalog();
  if (!await courseDataAuthorityCurrent(authorityGeneration)) throw new Error("course_data_consent_required");
  if (binding.provider === "moodle") {
    const operation = state.operations.get("moodle_get_course_participant_roster");
    if (!operation) throw new Error("private_chat_roster_unavailable");
    const result = await executeOperation(binding, operation, { course_id: binding.courseId }, expiresAt);
    if (!await courseDataAuthorityCurrent(authorityGeneration)) throw new Error("course_data_consent_required");
    const roster = result?.data;
    if (!result?.ok || result.truncated !== false || roster?.schema !== "morrow.moodle-course-roster.v1"
      || roster.complete !== true || roster.status !== "complete" || roster.sourceBindingId !== binding.sourceBindingId
      || roster.courseId !== binding.courseId) throw new Error("private_chat_roster_incomplete");
    return sourceProtectedRoster(roster.identities);
  }
  const currentOperation = state.operations.get("canvas_list_users_in_course_users");
  const historyOperation = state.operations.get("canvas_list_enrollments_courses");
  if (!currentOperation || !historyOperation) throw new Error("private_chat_roster_unavailable");
  const current = await executeOperation(binding, currentOperation, {
    course_id: binding.courseId,
    include: ["enrollments", "uuid"],
    enrollment_type: ["student"],
    enrollment_state: ["active", "invited", "rejected", "completed", "inactive"],
    morrow_max_pages: 50,
  }, expiresAt);
  if (!await courseDataAuthorityCurrent(authorityGeneration)) throw new Error("course_data_consent_required");
  const history = await executeOperation(binding, historyOperation, {
    course_id: binding.courseId,
    type: ["StudentEnrollment"], state: ["deleted"], include: ["uuid"], morrow_max_pages: 50,
  }, expiresAt);
  if (!await courseDataAuthorityCurrent(authorityGeneration)) throw new Error("course_data_consent_required");
  if (!current?.ok || current.truncated !== false || !Array.isArray(current.data)
    || !history?.ok || history.truncated !== false || !Array.isArray(history.data)) throw new Error("private_chat_roster_incomplete");
  return canvasProtectedRoster(current.data, history.data, binding.courseId);
}

/**
 * Asks the gateway for the course labels of the students this message names, so
 * a student has the same label here as in every tool result. Only platform ids
 * cross; the gateway answers from its own course roster and learner vault.
 */
function privateChatCourseLabels(chat, command, binding, learnerIds) {
  if (chat.timer) clearTimeout(chat.timer);
  chat.timer = null;
  chat.pending = null;
  return new Promise((resolve, reject) => {
    chat.awaitingLabels = {
      sourceBindingId: binding.sourceBindingId,
      courseId: binding.courseId,
      learnerIds: [...learnerIds],
      resolve,
      reject,
      timer: setTimeout(() => {
        if (state.privateChat !== chat || !chat.awaitingLabels) return;
        chat.awaitingLabels = null;
        reject(new Error("private_chat_labels_unavailable"));
        clearPrivateChat();
      }, 60_000),
    };
    sendResult(command, true, {
      schema: "morrow.private-chat.exchange.v1", status: "labels_required",
      sessionId: chat.sessionId, sourceBindingId: binding.sourceBindingId, courseId: binding.courseId,
      learnerIds: [...learnerIds].sort(),
    }, null);
  });
}

async function submitPrivateChatMessage(sourceBindingId, text, assertedIdentifiers, confirmedNames = []) {
  const authorityGeneration = state.courseDataAuthorityGeneration;
  if (!await courseDataAuthorityCurrent(authorityGeneration)) throw new Error("course_data_consent_required");
  const chat = state.privateChat;
  let command = chat?.pending;
  if (!chat || !command) throw new Error("private_chat_start_required");
  if (typeof sourceBindingId !== "string" || !/^[A-Za-z0-9_.:@-]{1,160}$/.test(sourceBindingId)
    || typeof text !== "string" || !text.trim() || text.length > 100_000
    || !Array.isArray(assertedIdentifiers) || assertedIdentifiers.length > 100
    || assertedIdentifiers.some((value) => typeof value !== "string" || !value.trim() || value.length > 500)
    || !Array.isArray(confirmedNames) || confirmedNames.length > 100
    || confirmedNames.some((value) => typeof value !== "string" || !value.trim() || value.length > 500)) {
    throw new Error("private_chat_message_invalid");
  }
  const binding = await bindingFor(sourceBindingId, { fresh: true });
  if (!await courseDataAuthorityCurrent(authorityGeneration)) throw new Error("course_data_consent_required");
  if (!binding?.runtimeVerified || !/^[1-9][0-9]{0,18}$/.test(String(binding.courseId))) throw new Error("private_chat_course_unavailable");
  if (chat.sourceBindingId && (chat.sourceBindingId !== binding.sourceBindingId || chat.courseId !== binding.courseId)) {
    throw new Error("private_chat_scope_change_refused");
  }
  const roster = await privateChatRoster(binding, Math.min(command.expiresAt, Date.now() + 60_000), authorityGeneration);
  const request = {
    sourceBindingId: binding.sourceBindingId,
    courseId: binding.courseId,
    text,
    assertedIdentifiers,
    roster,
    rosterComplete: true,
    rosterFreshAt: Date.now(),
    labelsById: chat.labelsById,
  };
  const draft = protectLocalRequest(request);
  if (state.privateChat !== chat || chat.pending !== command || command.expiresAt <= Date.now()) throw new Error("private_chat_exchange_changed");
  const unconfirmed = draft.unmatchedNames.filter((name) => !confirmedNames.includes(name));
  if (unconfirmed.length) return { status: "review", names: unconfirmed };
  let assignedLabelsById;
  if (draft.usedIds.length) {
    const assigned = await privateChatCourseLabels(chat, command, binding, draft.usedIds);
    command = assigned.command;
    assignedLabelsById = assigned.labelsById;
  }
  const protectedRequest = protectLocalRequest({ ...request, ...(assignedLabelsById ? { assignedLabelsById } : {}) });
  const protectedText = protectedRequest.protectedText;
  rememberPrivateChatLabels(binding.sourceBindingId, protectedRequest.labelsById);
  if (state.privateChat !== chat || chat.pending !== command || command.expiresAt <= Date.now()) throw new Error("private_chat_exchange_changed");
  chat.sourceBindingId = binding.sourceBindingId;
  chat.courseId = binding.courseId;
  chat.labelsById = protectedRequest.labelsById;
  const names = new Map(roster.map((identity) => [String(identity.id), identity.name]));
  for (const id of protectedRequest.usedIds) {
    const label = protectedRequest.labelsById[id];
    if (label && names.get(id)) chat.namesByLabel[label] = names.get(id);
  }
  chat.messages.push({ role: "user", text: protectedText });
  if (chat.timer) clearTimeout(chat.timer);
  chat.timer = null;
  chat.pending = null;
  sendResult(command, true, {
    schema: "morrow.private-chat.exchange.v1", status: "message",
    sessionId: chat.sessionId, sourceBindingId: chat.sourceBindingId, courseId: chat.courseId, protectedText,
  }, null);
  notifyPrivateChatChanged();
  return { status: "sent", protectedText };
}

/** How long a preview may reuse the roster it already read, inside the request's own 60 s window. */
const PRIVATE_CHAT_PREVIEW_ROSTER_MS = 30_000;

/**
 * The drawer's live preview: the same draft protection Submit uses, answered to the settings page
 * so it can show which names it matched and which name-like words need a decision. It reads the
 * roster once and reuses that copy for a short window; a send still reads a fresh roster.
 */
async function previewPrivateChatMessage(sourceBindingId, text, assertedIdentifiers, labelsRequired = false) {
  const authorityGeneration = state.courseDataAuthorityGeneration;
  if (!await courseDataAuthorityCurrent(authorityGeneration)) throw new Error("course_data_consent_required");
  if (typeof sourceBindingId !== "string" || !/^[A-Za-z0-9_.:@-]{1,160}$/.test(sourceBindingId)
    || typeof text !== "string" || !text.trim() || text.length > 100_000
    || !Array.isArray(assertedIdentifiers) || assertedIdentifiers.length > 100
    || assertedIdentifiers.some((value) => typeof value !== "string" || !value.trim() || value.length > 500)) {
    throw new Error("private_chat_message_invalid");
  }
  const binding = await bindingFor(sourceBindingId, { fresh: true });
  if (!await courseDataAuthorityCurrent(authorityGeneration)) throw new Error("course_data_consent_required");
  if (!binding?.runtimeVerified || !/^[1-9][0-9]{0,18}$/.test(String(binding.courseId))) throw new Error("private_chat_course_unavailable");
  const chat = state.privateChat;
  if (chat?.sourceBindingId && (chat.sourceBindingId !== binding.sourceBindingId || chat.courseId !== binding.courseId)) {
    throw new Error("private_chat_scope_change_refused");
  }
  const now = Date.now();
  const reusable = (cached) => cached && cached.sourceBindingId === binding.sourceBindingId
    && cached.courseId === binding.courseId && now - cached.at >= 0 && now - cached.at <= PRIVATE_CHAT_PREVIEW_ROSTER_MS;
  let cached = chat ? chat.previewRoster : state.privateChatPreviewRoster;
  if (!reusable(cached)) {
    const roster = await privateChatRoster(binding, now + 60_000, authorityGeneration);
    if (chat && state.privateChat !== chat) throw new Error("private_chat_exchange_changed");
    cached = { sourceBindingId: binding.sourceBindingId, courseId: binding.courseId, roster, at: Date.now() };
    if (chat) chat.previewRoster = cached;
    else state.privateChatPreviewRoster = cached;
  }
  const knownLabels = { ...privateChatKnownLabels(binding.sourceBindingId), ...(chat?.labelsById || {}) };
  const draft = protectLocalRequest({
    sourceBindingId: binding.sourceBindingId,
    courseId: binding.courseId,
    text,
    assertedIdentifiers,
    roster: cached.roster,
    rosterComplete: true,
    rosterFreshAt: cached.at,
    labelsById: knownLabels,
  });
  // Copying without an assistant must use the labels Morrow's tools use. The Bridge only knows
  // those labels after Morrow published them for this course, so a cold copy refuses to guess.
  if (labelsRequired && draft.usedIds.some((id) => !Object.hasOwn(knownLabels, String(id)))) {
    throw new Error("private_chat_labels_unavailable");
  }
  const names = new Map(cached.roster.map((identity) => [String(identity.id), identity.name]));
  return {
    matched: draft.usedIds
      .map((id) => ({ name: names.get(String(id)) || null, label: Object.hasOwn(knownLabels, String(id)) ? knownLabels[String(id)] : null }))
      .filter((entry) => entry.name),
    unmatched: [...draft.unmatchedNames],
    protectedText: draft.protectedText,
  };
}
function editPermissionSummary(permission) {
  return {
    schema: permission.schema,
    revision: permission.revision,
    scopeDigest: permission.scopeDigest,
    catalogDigest: permission.catalogDigest,
    sourceBindingId: permission.sourceBindingId,
    ...(permission.expiresAt === undefined ? {} : { expiresAt: permission.expiresAt }),
  };
}

async function saveEditPolicy(sourceBindingId, enabledCategories, authorityGeneration = state.courseDataAuthorityGeneration) {
  if (typeof sourceBindingId !== "string" || !sourceBindingId || !Array.isArray(enabledCategories) || !enabledCategories.length) throw new Error("edit_policy_categories_invalid");
  await requireCourseDataAuthority(authorityGeneration);
  const api = await catalog();
  const result = await queueStorageMutation(async (lease) => {
    await requireCourseDataAuthority(authorityGeneration);
    const stored = await storage();
    const binding = (stored.bindings || []).find((candidate) => candidate.sourceBindingId === sourceBindingId);
    if (!binding) throw new Error("edit_policy_binding_missing");
    let anchor = anchorForBinding(binding, stored.siteAnchors);
    let anchorFresh = Boolean(anchor && await siteAnchorMatches(anchor, { fresh: true, lease }));
    if (!anchorFresh && binding.siteAnchorId && stored.openPlatformWhenNeeded !== false) {
      // WI-1.2 (D1a): mirrors bindingForCommand's single open-and-recheck retry, so a save fails
      // with edit_policy_binding_stale only after the Bridge tried opening the site once.
      await openPlatform(binding.siteAnchorId, binding.sourceBindingId, { lease }).catch(() => undefined);
      const retried = await storage();
      anchor = anchorForBinding(binding, retried.siteAnchors);
      anchorFresh = Boolean(anchor && await siteAnchorMatches(anchor, { fresh: true, lease }));
    }
    if (!anchorFresh) throw new Error("edit_policy_binding_stale");
    const policies = storedPolicies(stored.editPolicies);
    const revisions = storedPolicyRevisions(stored.editPolicyRevisions);
    const priorRevision = Math.max(Number.isSafeInteger(revisions[sourceBindingId]) ? revisions[sourceBindingId] : 0, Number.isSafeInteger(policies[sourceBindingId]?.revision) ? policies[sourceBindingId].revision : 0);
    const editPermission = await createEditPermission({ binding, catalogDigest: api.catalogDigest, revision: priorRevision + 1, enabledCategories, operations: catalogOperations() });
    await setCourseDataBoundFields(chrome.storage.local, {
      editPolicies: { ...policies, [sourceBindingId]: editPermission },
      editPolicyRevisions: { ...revisions, [sourceBindingId]: editPermission.revision },
    }, stored, authorityGeneration);
    return editPermission;
  });
  await requireCourseDataAuthority(authorityGeneration);
  await publishBindings();
  await requireCourseDataAuthority(authorityGeneration);
  return { editPermission: result };
}

async function revokeEditPolicy(sourceBindingId, authorityGeneration = state.courseDataAuthorityGeneration) {
  if (typeof sourceBindingId !== "string" || !sourceBindingId) throw new Error("edit_policy_binding_missing");
  const result = await queueStorageMutation(async () => {
    await requireCourseDataAuthority(authorityGeneration);
    const stored = await storage();
    if (!(stored.bindings || []).some((candidate) => candidate.sourceBindingId === sourceBindingId)) throw new Error("edit_policy_binding_missing");
    const policies = storedPolicies(stored.editPolicies);
    const revisions = storedPolicyRevisions(stored.editPolicyRevisions);
    const priorRevision = Math.max(Number.isSafeInteger(revisions[sourceBindingId]) ? revisions[sourceBindingId] : 0, Number.isSafeInteger(policies[sourceBindingId]?.revision) ? policies[sourceBindingId].revision : 0);
    const nextPolicies = { ...policies };
    delete nextPolicies[sourceBindingId];
    await setCourseDataBoundFields(chrome.storage.local, {
      editPolicies: nextPolicies,
      editPolicyRevisions: { ...revisions, [sourceBindingId]: priorRevision + 1 },
    }, stored, authorityGeneration);
    return priorRevision + 1;
  });
  await requireCourseDataAuthority(authorityGeneration);
  await publishBindings();
  await requireCourseDataAuthority(authorityGeneration);
  return { revoked: true, revision: result };
}

/**
 * Disconnects one course. Its connection, its Edit access and its first-read record are removed,
 * and its policy revision still rises, so a change prepared under the old access cannot apply if
 * the course is connected again. The site, the other courses and Chrome site access stay.
 */
async function disconnectCourse(sourceBindingId, authorityGeneration = state.courseDataAuthorityGeneration) {
  if (typeof sourceBindingId !== "string" || !sourceBindingId) throw new Error("edit_policy_binding_missing");
  let releasedAnchorTabId = null;
  await queueStorageMutation(async () => {
    await requireCourseDataAuthority(authorityGeneration);
    const stored = await storage();
    if (stored.courseAccessMode === "account") throw new Error("course_access_account_scope");
    const binding = (stored.bindings || []).find((candidate) => candidate.sourceBindingId === sourceBindingId);
    if (!binding) throw new Error("edit_policy_binding_missing");
    if (!(stored.bindings || []).some((candidate) => candidate.sourceBindingId !== sourceBindingId && candidate.siteAnchorId === binding.siteAnchorId)) {
      releasedAnchorTabId = anchorForBinding(binding, stored.siteAnchors)?.tabId ?? null;
    }
    const policies = storedPolicies(stored.editPolicies);
    const revisions = storedPolicyRevisions(stored.editPolicyRevisions);
    const priorRevision = Math.max(Number.isSafeInteger(revisions[sourceBindingId]) ? revisions[sourceBindingId] : 0, Number.isSafeInteger(policies[sourceBindingId]?.revision) ? policies[sourceBindingId].revision : 0);
    const nextPolicies = { ...policies };
    delete nextPolicies[sourceBindingId];
    const selected = selectedCourseKeys(stored);
    selected.delete(courseAccessKey(binding));
    await setCourseDataBoundFields(chrome.storage.local, {
      bindings: (stored.bindings || []).filter((candidate) => candidate.sourceBindingId !== sourceBindingId),
      editPolicies: nextPolicies,
      editPolicyRevisions: { ...revisions, [sourceBindingId]: priorRevision + 1 },
      selectedCourseKeys: [...selected],
      ...(stored.firstCourseRead?.sourceBindingId === sourceBindingId ? { firstCourseRead: null } : {}),
    }, stored, authorityGeneration);
  });
  if (Number.isInteger(releasedAnchorTabId)) await releaseAnchorTab(releasedAnchorTabId);
  await requireCourseDataAuthority(authorityGeneration);
  await publishBindings();
  await requireCourseDataAuthority(authorityGeneration);
  forgetPrivateChatLabels(sourceBindingId);
  return { disconnected: true, sourceBindingId };
}

function bridgePolicySet(command) {
  if (!command || command.protocolVersion !== PROTOCOL_VERSION || command.kind !== "edit_policy_set"
    || Object.keys(command).some((key) => !["schema", "protocolVersion", "requestId", "operationId", "kind", "editPolicySet", "generation", "createdAt", "expiresAt"].includes(key))) {
    throw new Error("edit_policy_set_invalid");
  }
  if (command.generation !== state.generation || !Number.isSafeInteger(command.expiresAt) || Date.now() > command.expiresAt) {
    throw new Error("edit_policy_set_stale");
  }
  const value = command.editPolicySet;
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !["mode", "selections", "merge"].includes(key))
    || !["edit", "plan"].includes(value.mode) || !Array.isArray(value.selections) || !value.selections.length) {
    throw new Error("edit_policy_set_invalid");
  }
  // WI-4.1/WI-4.2: checked again here, the same as normalizeBridgeEditPolicySet in
  // packages/bridge-protocol, because a command reaches this worker straight from the socket.
  if (value.merge !== undefined && (value.mode !== "edit" || value.merge !== true)) throw new Error("edit_policy_set_invalid");
  const selections = value.selections.map((selection) => {
    if (!selection || typeof selection !== "object" || Array.isArray(selection)
      || Object.keys(selection).some((key) => !["sourceBindingId", "expectedPolicyRevision", "enabledCategories"].includes(key))
      || typeof selection.sourceBindingId !== "string" || !/^[A-Za-z0-9_.:@-]{1,160}$/.test(selection.sourceBindingId)
      || !Number.isSafeInteger(selection.expectedPolicyRevision) || selection.expectedPolicyRevision < 0) {
      throw new Error("edit_policy_set_invalid");
    }
    if (value.mode === "plan") {
      if (selection.enabledCategories !== undefined) throw new Error("edit_policy_set_invalid");
      return { sourceBindingId: selection.sourceBindingId, expectedPolicyRevision: selection.expectedPolicyRevision };
    }
    if (!Array.isArray(selection.enabledCategories) || !selection.enabledCategories.length || selection.enabledCategories.length > EDIT_POLICY_SELECTION_LIMIT
      || selection.enabledCategories.some((category) => typeof category !== "string" || !/^[A-Za-z0-9_.:@-]{1,160}$/.test(category))
      || new Set(selection.enabledCategories).size !== selection.enabledCategories.length
      || selection.enabledCategories.some((category, index) => index > 0 && selection.enabledCategories[index - 1] >= category)) {
      throw new Error("edit_policy_set_invalid");
    }
    return { sourceBindingId: selection.sourceBindingId, expectedPolicyRevision: selection.expectedPolicyRevision, enabledCategories: selection.enabledCategories };
  });
  if (new Set(selections.map((selection) => selection.sourceBindingId)).size !== selections.length
    || selections.some((selection, index) => index > 0 && selections[index - 1].sourceBindingId >= selection.sourceBindingId)) {
    throw new Error("edit_policy_set_invalid");
  }
  return {
    mode: value.mode,
    selections,
    ...(value.merge === undefined ? {} : { merge: value.merge }),
  };
}

function bridgePolicyOptionsGet(command) {
  if (!command || command.protocolVersion !== PROTOCOL_VERSION || command.kind !== "edit_policy_options_get"
    || Object.keys(command).some((key) => !["schema", "protocolVersion", "requestId", "operationId", "kind", "sourceBindingId", "generation", "createdAt", "expiresAt"].includes(key))) {
    throw new Error("edit_policy_options_invalid");
  }
  if (command.generation !== state.generation || !Number.isSafeInteger(command.expiresAt) || Date.now() > command.expiresAt) {
    throw new Error("edit_policy_options_stale");
  }
  if (typeof command.sourceBindingId !== "string" || !/^[A-Za-z0-9_.:@-]{1,160}$/.test(command.sourceBindingId)) {
    throw new Error("edit_policy_options_invalid");
  }
  return command.sourceBindingId;
}

const MAX_BRIDGE_UI_REVIEWS = 20;
const BRIDGE_UI_REVIEW_PATH = /^\/(operations|batches)\/[A-Za-z0-9_.:@-]{8,160}$/;

/**
 * The per-entry check for one UI review list, shared by `reviews` and `unresolved`: one loopback
 * operations or batches address and one label of at most 120 characters.
 */
function normalizeBridgeUiReviewList(value) {
  if (!Array.isArray(value) || value.length > MAX_BRIDGE_UI_REVIEWS) {
    throw new Error("ui_state_invalid");
  }
  return value.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || Object.keys(entry).some((key) => !["url", "label"].includes(key))) {
      throw new Error("ui_state_invalid");
    }
    if (typeof entry.url !== "string" || !entry.url.length || entry.url.length > 300) throw new Error("ui_state_invalid");
    let parsed;
    try {
      parsed = new URL(entry.url);
    } catch {
      throw new Error("ui_state_invalid");
    }
    if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || !parsed.port || parsed.search || parsed.hash
      || parsed.username || parsed.password || parsed.href !== entry.url || !BRIDGE_UI_REVIEW_PATH.test(parsed.pathname)) {
      throw new Error("ui_state_invalid");
    }
    if (typeof entry.label !== "string" || !entry.label.length || entry.label.length > 120) throw new Error("ui_state_invalid");
    return { url: entry.url, label: entry.label };
  });
}

/**
 * The reviews waiting for the person, pushed by the runtime after an operation or a batch enters
 * or leaves `awaiting_approval` (D1b, WI-2.4), and the sent changes Morrow could not confirm
 * yet (`unresolved`, Track B #5). Checked again here, the same as `normalizeBridgeUiState` in
 * packages/bridge-protocol, because a command reaches this worker straight from the socket.
 */
function bridgeUiState(command) {
  if (!command || command.protocolVersion !== PROTOCOL_VERSION || command.kind !== "ui_state"
    || Object.keys(command).some((key) => !["schema", "protocolVersion", "requestId", "operationId", "kind", "uiState", "generation", "createdAt", "expiresAt"].includes(key))) {
    throw new Error("ui_state_invalid");
  }
  if (command.generation !== state.generation || !Number.isSafeInteger(command.expiresAt) || Date.now() > command.expiresAt) {
    throw new Error("ui_state_stale");
  }
  const value = command.uiState;
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !["reviews", "unresolved", "presence", "learnerNames"].includes(key))) {
    throw new Error("ui_state_invalid");
  }
  const presence = value.presence === undefined ? null : parseReviewApprovalPresence(value.presence);
  const learnerNames = parseReviewLearnerNames(value.learnerNames);
  const reviews = normalizeBridgeUiReviewList(value.reviews);
  const unresolved = value.unresolved === undefined ? [] : normalizeBridgeUiReviewList(value.unresolved);
  return {
    reviews,
    ...(unresolved.length ? { unresolved } : {}),
    ...(presence ? { presence } : {}),
    ...(learnerNames.length ? { learnerNames } : {}),
  };
}

/**
 * Stores the checked list in memory only, lets the badge reflect the new count (WI-1.3), and tells
 * an open popup to read it.
 */
async function applyBridgeUiState(uiState) {
  // The runtime sends the current key each time, so an absent key forgets the stored one: a
  // prior review's key is never left signing-capable once the runtime stops vouching for it.
  if (uiState.presence) await storeReviewApprovalPresence(uiState.presence).catch(() => undefined);
  else await clearReviewApprovalPresence().catch(() => undefined);
  // The runtime sends every review's names each time, so an absent list forgets them all.
  await storeReviewLearnerNames(uiState.learnerNames || []).catch(() => undefined);
  state.reviews = uiState.reviews;
  state.reviewsWaiting = uiState.reviews.length;
  state.unresolved = uiState.unresolved || [];
  state.unresolvedWaiting = state.unresolved.length;
  await refreshBadge();
  void refreshCanvasKeepWarm().catch(() => {});
  void chrome.runtime.sendMessage({ type: "morrow_bridge_status_changed" }).catch(() => undefined);
  void maybeReloadForDeferredUpdate();
  return { schema: "morrow.bridge.ui-state.v1", accepted: uiState.reviews.length };
}

// The waiting reviews, the approval key, and the learner names belong to one Morrow connection, so
// they end with it.
function clearBridgeReviews() {
  // Names first: open review tabs are found by the key's origin, so the key must outlast them.
  void clearReviewLearnerNames().finally(clearReviewApprovalPresence);
  const unresolvedWaiting = Number.isSafeInteger(state.unresolvedWaiting) ? state.unresolvedWaiting : 0;
  if (!state.reviews.length && !state.reviewsWaiting && !unresolvedWaiting) {
    void refreshCanvasKeepWarm().catch(() => {});
    return;
  }
  state.reviews = [];
  state.reviewsWaiting = 0;
  state.unresolved = [];
  state.unresolvedWaiting = 0;
  void refreshBadge().catch(() => undefined);
  void maybeReloadForDeferredUpdate();
}

async function editPolicyOptions(sourceBindingId, authorityGeneration = state.courseDataAuthorityGeneration) {
  await requireCourseDataAuthority(authorityGeneration);
  const api = await catalog();
  await requireCourseDataAuthority(authorityGeneration);
  const stored = await storage();
  const binding = (stored.bindings || []).find((candidate) => candidate.sourceBindingId === sourceBindingId);
  if (!binding) throw new Error("edit_policy_binding_missing");
  const anchor = anchorForBinding(binding, stored.siteAnchors);
  const permissions = storedPolicies(stored.editPolicies);
  const revisions = storedPolicyRevisions(stored.editPolicyRevisions);
  const editPermission = await editPermissionFor(binding, stored, api);
  const policyRevision = Math.max(
    Number.isSafeInteger(revisions[sourceBindingId]) ? revisions[sourceBindingId] : 0,
    Number.isSafeInteger(permissions[sourceBindingId]?.revision) ? permissions[sourceBindingId].revision : 0,
  );
  const runtimeVerified = Boolean(anchor && await siteAnchorMatches(anchor, { fresh: true }));
  await requireCourseDataAuthority(authorityGeneration);
  return {
    schema: "morrow.bridge.edit-options.v1",
    sourceBindingId,
    provider: binding.provider,
    catalogDigest: api.catalogDigest,
    policyRevision,
    runtimeVerified,
    options: categoriesForBinding(binding, catalogOperations()),
    ...(editPermission ? { editPermission } : {}),
  };
}

async function applyBridgePolicySet(policySet, command) {
  const api = await catalog();
  const result = await queueStorageMutation(async (lease) => {
    const stored = await storage();
    const policies = storedPolicies(stored.editPolicies);
    const revisions = storedPolicyRevisions(stored.editPolicyRevisions);
    const nextPolicies = { ...policies };
    const nextRevisions = { ...revisions };
    const entries = [];
    let changed = false;
    for (const selection of policySet.selections) {
      const binding = (stored.bindings || []).find((candidate) => candidate.sourceBindingId === selection.sourceBindingId);
      if (!binding) {
        entries.push({ sourceBindingId: selection.sourceBindingId, state: "unavailable", code: "edit_policy_binding_missing" });
        continue;
      }
      const priorRevision = Math.max(Number.isSafeInteger(revisions[selection.sourceBindingId]) ? revisions[selection.sourceBindingId] : 0, Number.isSafeInteger(policies[selection.sourceBindingId]?.revision) ? policies[selection.sourceBindingId].revision : 0);
      const permission = await editPermissionFor(binding, stored, api);
      if (priorRevision !== selection.expectedPolicyRevision) {
        entries.push({ sourceBindingId: selection.sourceBindingId, state: permission ? "edit" : "plan", revision: priorRevision, ...(permission ? { editPermission: permission } : {}), code: "edit_policy_revision_stale" });
        continue;
      }
      if (policySet.mode === "plan") {
        if (!Object.hasOwn(nextPolicies, selection.sourceBindingId)) {
          entries.push({ sourceBindingId: selection.sourceBindingId, state: "plan", revision: priorRevision, changed: false });
          continue;
        }
        delete nextPolicies[selection.sourceBindingId];
        nextRevisions[selection.sourceBindingId] = priorRevision + 1;
        entries.push({ sourceBindingId: selection.sourceBindingId, state: "plan", revision: priorRevision + 1, changed: true });
        changed = true;
        continue;
      }
      // A command from the Morrow socket never turns on an action that removes content. The person
      // turns those on in Plan and Edit settings, which saves through saveEditPolicy instead.
      if (destructiveCategoryIds(selection.enabledCategories, binding, catalogOperations()).length) {
        entries.push({ sourceBindingId: selection.sourceBindingId, state: permission ? "edit" : "plan", revision: priorRevision, ...(permission ? { editPermission: permission } : {}), code: "edit_policy_destructive_refused" });
        continue;
      }
      const anchor = anchorForBinding(binding, stored.siteAnchors);
      if (!anchor || !await siteAnchorMatches(anchor, { fresh: true, lease })) {
        entries.push({ sourceBindingId: selection.sourceBindingId, state: permission ? "edit" : "plan", revision: priorRevision, ...(permission ? { editPermission: permission } : {}), code: "edit_policy_binding_stale" });
        continue;
      }
      try {
        // WI-4.2 (F7): a merge unions the sent categories into an active grant. Edit is not timed, so
        // a new grant has no end time. A grant saved while Edit was timed keeps its own end time
        // through a merge: it lapses to Plan then, and a merge never extends it.
        const merging = policySet.merge === true && Boolean(permission);
        const enabledCategories = merging
          ? [...new Set([...permission.enabledCategories, ...selection.enabledCategories])].sort()
          : selection.enabledCategories;
        const expiresAt = merging ? permission.expiresAt : undefined;
        const editPermission = await createEditPermission({
          binding,
          catalogDigest: api.catalogDigest,
          revision: priorRevision + 1,
          enabledCategories,
          operations: catalogOperations(),
          expiresAt,
        });
        nextPolicies[selection.sourceBindingId] = editPermission;
        nextRevisions[selection.sourceBindingId] = editPermission.revision;
        entries.push({ sourceBindingId: selection.sourceBindingId, state: "edit", revision: editPermission.revision, changed: true, editPermission });
        changed = true;
      } catch (error) {
        entries.push({ sourceBindingId: selection.sourceBindingId, state: permission ? "edit" : "plan", revision: priorRevision, ...(permission ? { editPermission: permission } : {}), code: policyCode(error) });
      }
    }
    if (changed) {
      if (await bridgeCommandCancelled(command)) throw new Error("edit_policy_set_stale");
      await chrome.storage.local.set({ editPolicies: nextPolicies, editPolicyRevisions: nextRevisions });
    }
    return { schema: "morrow.bridge.edit-policy-set.v1", mode: policySet.mode, entries };
  });
  await publishBindings();
  return result;
}

const DISCOVERY_COURSE_KEYS = new Set(["id", "name", "code", "term", "role", "favorite", "published"]);

function discoveryOptionalString(value, max = 120) {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error("course_discovery_failed");
  const trimmed = value.trim().slice(0, max);
  return trimmed ? trimmed : undefined;
}

function discoveryOptionalBoolean(value) {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new Error("course_discovery_failed");
  return value;
}

function discoveryCourses(value, maximum = DISCOVERY_PAGE_LIMIT) {
  if (!Array.isArray(value) || value.length > maximum) throw new Error("course_discovery_failed");
  const seen = new Set();
  const courses = value.map((course) => {
    if (!course || typeof course !== "object" || Array.isArray(course)
      || Object.keys(course).some((key) => !DISCOVERY_COURSE_KEYS.has(key))) throw new Error("course_discovery_failed");
    const id = decimalId(course.id);
    const name = typeof course.name === "string" ? course.name.trim().slice(0, 300) : "";
    if (!id || !name || seen.has(id)) throw new Error("course_discovery_failed");
    seen.add(id);
    const code = discoveryOptionalString(course.code);
    const term = discoveryOptionalString(course.term);
    const role = discoveryOptionalString(course.role);
    const favorite = discoveryOptionalBoolean(course.favorite);
    const published = discoveryOptionalBoolean(course.published);
    return {
      id,
      name,
      ...(code !== undefined ? { code } : {}),
      ...(term !== undefined ? { term } : {}),
      ...(role !== undefined ? { role } : {}),
      ...(favorite !== undefined ? { favorite } : {}),
      ...(published !== undefined ? { published } : {}),
    };
  });
  return courses.sort((left, right) => left.id.length - right.id.length || left.id.localeCompare(right.id, "en-US"));
}

function storedCourseMeta(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function nextCourseMeta(prior, origin, courses) {
  const next = { ...storedCourseMeta(prior) };
  for (const course of courses) {
    const { id: courseId, name, ...meta } = course;
    if (!courseId) continue;
    const key = `${origin}|${courseId}`;
    next[key] = { ...(next[key] || {}), name, ...meta };
  }
  return next;
}

async function writeCourseMeta(stored, origin, courses, authorityGeneration) {
  if (!Array.isArray(courses) || !courses.length) return;
  await setCourseDataBoundFields(chrome.storage.local, { courseMeta: nextCourseMeta(stored.courseMeta, origin, courses) }, stored, authorityGeneration);
}

function sameAnchorReceipt(receipt, anchor) {
  return receipt?.schema === "morrow.course-discovery.v1"
    && receipt.siteAnchorId === anchor.siteAnchorId
    && receipt.provider === anchor.provider
    && receipt.origin === anchor.origin
    && (receipt.siteUrl || "") === (anchor.siteUrl || "")
    && receipt.principalFingerprint === anchor.principalFingerprint
    && receipt.sessionGeneration === anchor.sessionGeneration
    && Number.isSafeInteger(receipt.pageNumber) && receipt.pageNumber >= 1
    && (receipt.provider !== "canvas" || (Array.isArray(receipt.visited)
      && receipt.visited.length === receipt.pageNumber
      && receipt.visited.every((value) => canvasDiscoveryUrl(value, anchor) === value)
      && new Set(receipt.visited).size === receipt.visited.length))
    && Number.isFinite(receipt.expiresAt) && Date.now() < receipt.expiresAt;
}

function canvasDiscoveryUrl(value, anchor) {
  if (typeof value !== "string" || new TextEncoder().encode(value).byteLength > DISCOVERY_NEXT_MAX_BYTES) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(value)?.[1] || "";
  return url.protocol === "https:" && url.origin === anchor.origin && url.pathname === "/api/v1/courses"
    && !authority.includes("@") && !url.username && !url.password && !value.includes("#") ? url.href : null;
}

function continuation(value, anchor) {
  if (value?.kind === "canvas_url") {
    const exact = canvasDiscoveryUrl(value.value, anchor);
    return exact ? { kind: "canvas_url", value: exact } : null;
  }
  if (value?.kind === "moodle_offset" && Number.isSafeInteger(value.value) && value.value > 0) return value;
  return null;
}

async function listAnchorCourses(anchor, next = null) {
  await wakeAnchorTab(anchor.tabId).catch(() => undefined);
  if (anchor.provider === "canvas") {
    try {
      if (next && next.kind !== "canvas_url") throw new Error("course_discovery_failed");
      await chrome.scripting.executeScript({ target: { tabId: anchor.tabId, frameIds: [0] }, files: ["src/canvas-content.js"] });
      const result = await chrome.tabs.sendMessage(anchor.tabId, { type: "morrow_canvas_list_courses", ...(next ? { next: next.value } : {}) }, { frameId: 0 });
      if (result?.ok !== true || result.profile?.origin !== anchor.origin || result.profile?.id !== anchor.principalId) throw new Error("course_discovery_failed");
      const complete = result.complete === true;
      const pageUrl = canvasDiscoveryUrl(result.pageUrl, anchor);
      const nextUrl = result.nextUrl === null ? null : canvasDiscoveryUrl(result.nextUrl, anchor);
      if (!pageUrl || (next && pageUrl !== next.value) || complete !== (nextUrl === null) || nextUrl === pageUrl) throw new Error("course_discovery_failed");
      return { courses: discoveryCourses(result.courses, DISCOVERY_PAGE_LIMIT), complete, pageUrl, next: nextUrl === null ? null : { kind: "canvas_url", value: nextUrl } };
    } catch {
      throw new Error("course_discovery_failed");
    }
  }
  if (anchor.provider === "moodle") {
    if (next && next.kind !== "moodle_offset") throw new Error("course_discovery_failed");
    const offset = next?.value || 0;
    const [execution] = await chrome.scripting.executeScript({
      target: { tabId: anchor.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleInPage,
      args: [JSON.stringify({ mode: "discover_courses", limit: DISCOVERY_PAGE_LIMIT, offset, expiresAt: Date.now() + 30_000 })],
    }).catch(() => []);
    const result = execution?.result;
    if (result?.ok !== true || result.sent !== true) throw new Error("course_discovery_failed");
    const data = result.data || {};
    const complete = data.complete === true;
    const nextOffset = Number.isSafeInteger(data.next_offset) && data.next_offset > offset ? data.next_offset : null;
    if (complete !== (nextOffset === null)) throw new Error("course_discovery_failed");
    return { courses: discoveryCourses(data.courses, DISCOVERY_PAGE_LIMIT), complete, next: nextOffset === null ? null : { kind: "moodle_offset", value: nextOffset } };
  }
  throw new Error("course_discovery_failed");
}

async function checkAnchorCourse(anchor, courseId) {
  await wakeAnchorTab(anchor.tabId).catch(() => undefined);
  if (anchor.provider === "canvas") {
    try {
      await chrome.scripting.executeScript({ target: { tabId: anchor.tabId, frameIds: [0] }, files: ["src/canvas-content.js"] });
      const result = await chrome.tabs.sendMessage(anchor.tabId, { type: "morrow_canvas_check_course", courseId }, { frameId: 0 });
      if (result?.ok !== true || result.profile?.origin !== anchor.origin || result.profile?.id !== anchor.principalId || result.course?.id !== courseId) throw new Error("course_selection_target_refused");
      return discoveryCourses([result.course], 1)[0];
    } catch (error) {
      if (error?.message === "course_selection_target_refused") throw error;
      throw new Error("course_selection_target_refused");
    }
  }
  if (anchor.provider === "moodle") {
    const [execution] = await chrome.scripting.executeScript({
      target: { tabId: anchor.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleInPage,
      args: [JSON.stringify({ mode: "check_course", courseId, expiresAt: Date.now() + 30_000 })],
    }).catch(() => []);
    const result = execution?.result;
    if (result?.ok !== true || result.sent !== true || result.data?.id !== courseId) throw new Error("course_selection_target_refused");
    return discoveryCourses([result.data], 1)[0];
  }
  throw new Error("course_selection_target_refused");
}

async function startCourseDiscovery(siteAnchorId, authorityGeneration = state.courseDataAuthorityGeneration) {
  if (typeof siteAnchorId !== "string" || !siteAnchorId) throw new Error("course_discovery_anchor_missing");
  return await queueStorageMutation(async (lease) => {
    await requireCourseDataAuthority(authorityGeneration);
    const stored = await storage();
    const anchor = storedAnchors(stored.siteAnchors).find((candidate) => candidate.siteAnchorId === siteAnchorId);
    if (!anchor) throw new Error("course_discovery_anchor_missing");
    if (!await siteAnchorMatches(anchor, { fresh: true, lease })) throw new Error("course_discovery_anchor_stale");
    const listed = await listAnchorCourses(anchor);
    if (!await siteAnchorMatches(anchor, { fresh: true, lease })) throw new Error("course_discovery_anchor_stale");
    const createdAt = Date.now();
    const receipt = {
      schema: "morrow.course-discovery.v1",
      discoveryReceiptId: `discovery:${crypto.randomUUID()}`,
      siteAnchorId: anchor.siteAnchorId,
      provider: anchor.provider,
      origin: anchor.origin,
      ...(anchor.siteUrl ? { siteUrl: anchor.siteUrl } : {}),
      principalFingerprint: anchor.principalFingerprint,
      sessionGeneration: anchor.sessionGeneration,
      createdAt,
      expiresAt: createdAt + DISCOVERY_TTL_MS,
      snapshotDigest: await sha256(JSON.stringify(listed.courses)),
      courses: listed.courses,
      pageNumber: 1,
      ...(anchor.provider === "canvas" ? { visited: [listed.pageUrl] } : {}),
      complete: listed.complete,
      next: listed.next,
    };
    const saved = await discoveries();
    const next = Object.fromEntries(Object.entries(storedDiscoveries(saved.courseDiscoveries)).filter(([, prior]) => prior?.siteAnchorId !== anchor.siteAnchorId));
    next[receipt.discoveryReceiptId] = receipt;
    await setCourseDataBoundFields(discoveryArea(), { courseDiscoveries: next }, saved, authorityGeneration);
    await writeCourseMeta(stored, anchor.origin, listed.courses, authorityGeneration);
    return publicDiscoveryReceipt(anchor, receipt);
  });
}

function publicDiscoveryReceipt(anchor, receipt) {
  return {
    siteAnchorId: anchor.siteAnchorId,
    provider: anchor.provider,
    origin: anchor.origin,
    ...(anchor.siteUrl ? { siteUrl: anchor.siteUrl } : {}),
    principalId: anchor.principalId,
    sessionGeneration: anchor.sessionGeneration,
    discoveryReceiptId: receipt.discoveryReceiptId,
    expiresAt: receipt.expiresAt,
    courses: receipt.courses,
    pageNumber: receipt.pageNumber,
    complete: receipt.complete,
    courseCount: receipt.courses.length,
  };
}

async function continueCourseDiscovery(siteAnchorId, discoveryReceiptId, authorityGeneration = state.courseDataAuthorityGeneration) {
  if (typeof siteAnchorId !== "string" || !siteAnchorId || typeof discoveryReceiptId !== "string" || !discoveryReceiptId) throw new Error("course_discovery_receipt_missing");
  return await queueStorageMutation(async (lease) => {
    await requireCourseDataAuthority(authorityGeneration);
    const stored = await storage();
    const anchor = storedAnchors(stored.siteAnchors).find((candidate) => candidate.siteAnchorId === siteAnchorId);
    if (!anchor) throw new Error("course_discovery_anchor_missing");
    const saved = await discoveries();
    const receipt = storedDiscoveries(saved.courseDiscoveries)[discoveryReceiptId];
    if (!receipt) throw new Error("course_discovery_receipt_missing");
    if (!sameAnchorReceipt(receipt, anchor)) throw new Error("course_discovery_receipt_stale");
    if (receipt.complete === true) throw new Error("course_discovery_complete");
    const next = continuation(receipt.next, anchor);
    if (!next) throw new Error("course_discovery_failed");
    if (next.kind === "canvas_url" && receipt.visited.includes(next.value)) {
      throw new Error("course_discovery_failed");
    }
    if (!await siteAnchorMatches(anchor, { fresh: true, lease })) throw new Error("course_discovery_anchor_stale");
    const listed = await listAnchorCourses(anchor, next);
    if (!await siteAnchorMatches(anchor, { fresh: true, lease })) throw new Error("course_discovery_anchor_stale");
    if (anchor.provider === "canvas" && listed.next && receipt.visited.includes(listed.next.value)) {
      throw new Error("course_discovery_failed");
    }
    const updated = {
      ...receipt,
      courses: listed.courses,
      snapshotDigest: await sha256(JSON.stringify(listed.courses)),
      pageNumber: receipt.pageNumber + 1,
      ...(anchor.provider === "canvas" ? { visited: [...receipt.visited, listed.pageUrl] } : {}),
      complete: listed.complete,
      next: listed.next,
    };
    const nextDiscoveries = { ...storedDiscoveries(saved.courseDiscoveries), [discoveryReceiptId]: updated };
    await setCourseDataBoundFields(discoveryArea(), { courseDiscoveries: nextDiscoveries }, saved, authorityGeneration);
    await writeCourseMeta(stored, anchor.origin, listed.courses, authorityGeneration);
    return publicDiscoveryReceipt(anchor, updated);
  });
}

async function saveCourseSelection(siteAnchorId, discoveryReceiptId, courseIds, authorityGeneration = state.courseDataAuthorityGeneration) {
  if (typeof siteAnchorId !== "string" || !siteAnchorId || typeof discoveryReceiptId !== "string" || !discoveryReceiptId
    || !Array.isArray(courseIds) || !courseIds.length || courseIds.length > DISCOVERY_PAGE_LIMIT) throw new Error("course_selection_invalid");
  const requestedIds = courseIds.map(decimalId);
  if (requestedIds.some((courseId) => !courseId) || new Set(requestedIds).size !== requestedIds.length) throw new Error("course_selection_invalid");
  const api = await catalog();
  const result = await queueStorageMutation(async (lease) => {
    await requireCourseDataAuthority(authorityGeneration);
    const stored = await storage();
    const anchor = storedAnchors(stored.siteAnchors).find((candidate) => candidate.siteAnchorId === siteAnchorId);
    if (!anchor) throw new Error("course_discovery_anchor_missing");
    const saved = await discoveries();
    const receipt = storedDiscoveries(saved.courseDiscoveries)[discoveryReceiptId];
    if (!receipt) throw new Error("course_discovery_receipt_missing");
    if (!sameAnchorReceipt(receipt, anchor)) throw new Error("course_discovery_receipt_stale");
    const offered = new Map(discoveryCourses(receipt.courses).map((course) => [course.id, course]));
    const ids = requestedIds;
    if (ids.some((courseId) => !offered.has(courseId))) throw new Error("course_selection_unavailable");
    if (!await siteAnchorMatches(anchor, { fresh: true, lease })) throw new Error("course_discovery_anchor_stale");
    const checked = [];
    for (const courseId of ids) checked.push(await checkAnchorCourse(anchor, courseId));
    if (!await siteAnchorMatches(anchor, { fresh: true, lease })) throw new Error("course_discovery_anchor_stale");
    const bindings = [...(stored.bindings || [])];
    const policies = { ...storedPolicies(stored.editPolicies) };
    const revisions = { ...storedPolicyRevisions(stored.editPolicyRevisions) };
    const granted = new Set();
    const added = [];
    for (const course of checked) {
      const existing = bindings.find((binding) => binding.siteAnchorId === anchor.siteAnchorId && binding.courseId === course.id);
      if (existing) {
        existing.courseName = course.name;
        added.push(existing);
        continue;
      }
      const binding = {
        sourceBindingId: `${anchor.siteAnchorId}:c${course.id}`,
        siteAnchorId: anchor.siteAnchorId,
        provider: anchor.provider,
        origin: anchor.origin,
        ...(anchor.siteUrl ? { siteUrl: anchor.siteUrl } : {}),
        principalFingerprint: anchor.principalFingerprint,
        principalId: anchor.principalId,
        sessionGeneration: anchor.sessionGeneration,
        courseId: course.id,
        courseName: course.name,
        runtimeVerified: true,
        lastSeenAt: Date.now(),
      };
      bindings.push(binding);
      const permission = await defaultEditPermission(binding, api.catalogDigest, courseHistoryRevision(anchor, course.id, policies, revisions));
      if (permission) {
        policies[binding.sourceBindingId] = permission;
        revisions[binding.sourceBindingId] = permission.revision;
        granted.add(binding.sourceBindingId);
      } else {
        delete policies[binding.sourceBindingId];
      }
      added.push(binding);
    }
    const courseMeta = nextCourseMeta(stored.courseMeta, anchor.origin, checked);
    const selected = selectedCourseKeys(stored);
    for (const binding of added) selected.add(courseAccessKey(binding));
    await setCourseDataBoundFields(chrome.storage.local, { bindings, editPolicies: policies, editPolicyRevisions: revisions, courseMeta, selectedCourseKeys: [...selected] }, stored, authorityGeneration);
    return {
      siteAnchorId: anchor.siteAnchorId,
      bindings: added.map(({ principalId: _principalId, siteAnchorId: _siteAnchorId, ...binding }) => (
        granted.has(binding.sourceBindingId) ? { ...binding, editPermission: editPermissionSummary(policies[binding.sourceBindingId]) } : binding
      )),
    };
  });
  await requireCourseDataAuthority(authorityGeneration);
  await publishBindings();
  await requireCourseDataAuthority(authorityGeneration);
  return result;
}

function clearBridgeHandshakeDeadline(socket = null) {
  const pending = state.handshakeDeadline;
  if (!pending || (socket && pending.socket !== socket)) return;
  clearTimeout(pending.timer);
  state.handshakeDeadline = null;
}

function resetBridgeReconnect() {
  if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
  state.reconnectTimer = null;
  state.reconnectAttempt = 0;
}

async function retrySavedBridgeConnection() {
  resetBridgeReconnect();
  await connectBridge();
}

/**
 * The person chose to use Morrow in this Chrome profile while another profile holds the
 * connection. The next attempt asks Morrow to move the connection here; the other profile then
 * waits. The same authenticated proof is required as for any connection.
 */
async function takeOverBridgeConnection() {
  const stored = await storage();
  if (!stored.token) throw new Error("bridge_not_paired");
  if (state.socket?.readyState === WebSocket.OPEN && state.generation > 0) return { requested: false, connected: true };
  // An attempt still opening or still proving itself is replaced by the takeover attempt.
  if (state.socket) retireBridgeSocket(state.socket, { closeCode: 1000, reason: "takeover_requested", reconnect: false });
  state.takeoverRequested = true;
  resetBridgeReconnect();
  await connectBridge();
  return { requested: true };
}

function retireBridgeSocket(socket, { closeCode = null, reason = "", reconnect = true } = {}) {
  if (state.socket !== socket) return false;
  clearBridgeHandshakeDeadline(socket);
  invalidateCourseDataAuthority(socket);
  state.socket = null;
  state.generation = 0;
  state.accepted = null;
  clearPrivateChat();
  clearBridgeReviews();
  if (Number.isInteger(closeCode)) {
    try { socket.close(closeCode, reason); } catch {}
  }
  void chrome.runtime.sendMessage({ type: "morrow_bridge_status_changed" }).catch(() => undefined);
  if (reconnect) scheduleReconnect();
  return true;
}

/**
 * Whether a review approval page flow is active. Returns null when session storage is
 * unreadable, which blocks an update reload exactly like an active flow does: quiescence
 * must be proven, never assumed.
 */
async function bridgeApprovalPresence() {
  try {
    const stored = await chrome.storage.session.get(REVIEW_APPROVAL_PRESENCE_SESSION_KEY);
    const presence = stored?.[REVIEW_APPROVAL_PRESENCE_SESSION_KEY];
    if (presence === undefined) return false;
    parseReviewApprovalPresence(presence);
    return true;
  } catch {
    return null;
  }
}

/**
 * Answers a Chrome Web Store update: reloads now only when this extension's own operation
 * state proves it is safe, per UPDATES.md. Otherwise the update waits: Chrome installs it
 * when the extension is idle, and each completion point below retries the reload sooner.
 */
async function handleStoreUpdateAvailable() {
  const presence = await bridgeApprovalPresence();
  const quiescent = updateReloadQuiescent({
    reviewsWaiting: Number.isSafeInteger(state.reviewsWaiting) ? state.reviewsWaiting : 1,
    reviewCount: state.reviews.length,
    inFlightCommands: state.bridgeCommands.size,
    queuedWrites: state.writeQueues.size,
    privateChatPending: state.privateChat?.pending != null,
    approvalPresence: presence !== false,
    handshakeInFlight: state.socket !== null && state.generation === 0,
  });
  if (!quiescent) {
    state.updatePending = true;
    void chrome.runtime.sendMessage({ type: "morrow_bridge_status_changed" }).catch(() => undefined);
    return;
  }
  state.updatePending = false;
  chrome.runtime.reload();
}

/** Retries a deferred Store update reload from an operation completion point. */
async function maybeReloadForDeferredUpdate() {
  if (state.updatePending !== true) return;
  await handleStoreUpdateAvailable().catch(() => undefined);
}

function startBridgeHandshakeDeadline(socket) {
  clearBridgeHandshakeDeadline();
  const timer = setTimeout(() => {
    if (state.handshakeDeadline?.socket !== socket) return;
    retireBridgeSocket(socket, { closeCode: 4408, reason: "bridge_handshake_timeout", reconnect: true });
  }, BRIDGE_HANDSHAKE_TIMEOUT_MS);
  state.handshakeDeadline = { socket, timer };
}

const BRIDGE_INSTANCE_KEY = "bridgeInstanceId";

/**
 * A random id this Chrome profile keeps for its Morrow Bridge. It is not a secret and carries no
 * course data. Morrow uses it to let this profile's own reconnect replace its earlier socket while
 * it refuses another profile that tries to take the connection by reconnecting.
 */
async function bridgeInstanceId() {
  const stored = await chrome.storage.local.get(BRIDGE_INSTANCE_KEY);
  const existing = stored?.[BRIDGE_INSTANCE_KEY];
  if (typeof existing === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(existing)) return existing;
  const created = crypto.randomUUID();
  await chrome.storage.local.set({ [BRIDGE_INSTANCE_KEY]: created });
  return created;
}

async function connectBridge() {
  const authorityGeneration = state.courseDataAuthorityGeneration;
  if (!await courseDataAuthorityCurrent(authorityGeneration)) return;
  const stored = await storage();
  if (stored.token) void chrome.alarms.create(BRIDGE_RECONNECT_ALARM, { periodInMinutes: 1 }).catch(() => undefined);
  if (!stored.token || state.socket?.readyState === WebSocket.OPEN || state.socket?.readyState === WebSocket.CONNECTING) return;
  const api = await catalog();
  const instanceId = await bridgeInstanceId();
  if (!await courseDataAuthorityCurrent(authorityGeneration)
    || state.socket?.readyState === WebSocket.OPEN || state.socket?.readyState === WebSocket.CONNECTING) return;
  // A takeover is one person's choice for one connection attempt, never a standing setting.
  const takeover = state.takeoverRequested === true;
  state.takeoverRequested = false;
  const socket = new WebSocket(bridgeUrl());
  const authentication = {
    schema: "morrow.bridge.authenticate.v1",
    protocolVersion: PROTOCOL_VERSION,
    clientNonce: bridgeNonce(),
    extensionId: chrome.runtime.id,
    ...bridgeHandshakeVersions(),
    catalogDigest: api.catalogDigest,
    sentAt: Date.now(),
  };
  let phase = "opening";
  let serverAuthenticated = false;
  let messageQueue = Promise.resolve();
  if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
  state.reconnectTimer = null;
  state.socket = socket;
  startBridgeHandshakeDeadline(socket);
  socket.onopen = () => {
    void bridgeConnectionAuthorityCurrent(socket, authorityGeneration).then((current) => {
      if (!current) {
        if (state.socket === socket) socket.close(1000, "course_data_authority_expired");
        return;
      }
      phase = "awaiting_challenge";
      socket.send(JSON.stringify(authentication));
    });
  };
  socket.onmessage = (event) => {
    if (typeof event.data !== "string" || event.data.length > MAX_BRIDGE_MESSAGE_BYTES
      || new TextEncoder().encode(event.data).byteLength > MAX_BRIDGE_MESSAGE_BYTES) {
      socket.close(4400, "invalid_message");
      return;
    }
    messageQueue = messageQueue.then(async () => {
      if (!await bridgeConnectionAuthorityCurrent(socket, authorityGeneration)) return;
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        socket.close(4400, "invalid_message");
        return;
      }
      if (phase === "awaiting_challenge") {
        const validShape = message?.schema === "morrow.bridge.challenge.v1"
          && message.protocolVersion === PROTOCOL_VERSION
          && Object.keys(message).every((key) => ["schema", "protocolVersion", "clientNonce", "serverNonce", "serverProof", "issuedAt"].includes(key))
          && message.clientNonce === authentication.clientNonce
          && /^[0-9a-f]{64}$/.test(message.serverNonce)
          && /^[0-9a-f]{64}$/.test(message.serverProof)
          && Number.isSafeInteger(message.issuedAt)
          && Math.abs(Date.now() - message.issuedAt) <= 30_000;
        if (!validShape) {
          state.authenticationProblem = "bridge_server_identity_refused";
          socket.close(4403, "bridge_server_identity_refused");
          return;
        }
        const expectedProof = await bridgeAuthenticationProof(stored.token, "server", authentication, message.serverNonce);
        if (!await bridgeConnectionAuthorityCurrent(socket, authorityGeneration)) return;
        if (!sameBridgeProof(expectedProof, message.serverProof)) {
          state.authenticationProblem = "bridge_server_identity_refused";
          socket.close(4403, "bridge_server_identity_refused");
          return;
        }
        serverAuthenticated = true;
        phase = "awaiting_ready";
        const bindings = await publicBindings();
        const clientProof = await bridgeAuthenticationProof(stored.token, "client", authentication, message.serverNonce);
        if (!await bridgeConnectionAuthorityCurrent(socket, authorityGeneration)) return;
        const hello = {
          schema: "morrow.bridge.hello.v1",
          protocolVersion: PROTOCOL_VERSION,
          clientNonce: authentication.clientNonce,
          serverNonce: message.serverNonce,
          clientProof,
          extensionId: authentication.extensionId,
          runtimeRevision: authentication.runtimeRevision,
          ...(authentication.extensionVersion ? { extensionVersion: authentication.extensionVersion } : {}),
          catalogDigest: authentication.catalogDigest,
          bindings,
          instanceId,
          ...(takeover ? { takeover: true } : {}),
          sentAt: Date.now(),
        };
        let serialized = JSON.stringify(hello);
        if (new TextEncoder().encode(serialized).byteLength > MAX_BRIDGE_MESSAGE_BYTES) {
          serialized = JSON.stringify({ ...hello, bindings: [] });
        }
        socket.send(serialized);
        return;
      }
      if (phase === "awaiting_ready") {
        const validReady = message?.schema === "morrow.bridge.ready.v1"
          && message.protocolVersion === PROTOCOL_VERSION
          && Object.keys(message).every((key) => ["schema", "protocolVersion", "generation", "acceptedExtensionId", "catalogDigest", "connectedAt"].includes(key))
          && Number.isSafeInteger(message.generation) && message.generation > 0
          && message.acceptedExtensionId === authentication.extensionId
          && message.catalogDigest === authentication.catalogDigest
          && Number.isSafeInteger(message.connectedAt);
        if (!validReady) {
          state.authenticationProblem = "bridge_server_identity_refused";
          socket.close(4403, "bridge_server_identity_refused");
          return;
        }
        await handleBridgeMessage(message, { socket, authorityGeneration });
        if (!await bridgeConnectionAuthorityCurrent(socket, authorityGeneration)) return;
        state.authenticationProblem = null;
        state.versionMismatch = false;
        state.ownership = null;
        phase = "active";
        clearBridgeHandshakeDeadline(socket);
        resetBridgeReconnect();
        await publishBindings();
        if (state.socket === socket) void chrome.runtime.sendMessage({ type: "morrow_bridge_status_changed" }).catch(() => undefined);
        return;
      }
      if (phase !== "active" || !serverAuthenticated) {
        socket.close(4403, "bridge_server_identity_refused");
        return;
      }
      void handleBridgeMessage(message, { socket, authorityGeneration }).catch(() => {
        if (state.socket === socket) socket.close(1011, "message_failed");
      });
    }).catch(() => {
      if (state.socket === socket) socket.close(1011, "message_failed");
    });
  };
  socket.onclose = (event) => {
    if (state.socket !== socket) return;
    // Morrow expects a different Morrow Bridge build. An update and a reload fix that, not
    // connecting again, so it is not an authentication problem. The reconnect alarm tries again.
    if (isBridgeVersionMismatchClose(event.code, event.reason)) {
      state.versionMismatch = true;
      state.authenticationProblem = null;
      retireBridgeSocket(socket, { reconnect: false });
      return;
    }
    if (event.code === 4403 && ["bridge_identity_refused", "bridge_server_identity_refused", "bridge_ready_mismatch"].includes(event.reason)) {
      state.authenticationProblem = event.reason;
      state.versionMismatch = false;
      retireBridgeSocket(socket, { reconnect: false });
      return;
    }
    // Another Chrome profile holds the connection, or the person moved it there. This profile
    // waits: its retries are refused without disturbing the owner, and it connects on its own once
    // the owner closes. Only the person's takeover here moves the connection back.
    if (event.code === 4409 && ["bridge_owned_by_other_profile", "superseded_by_other_profile"].includes(event.reason)) {
      state.ownership = "other_profile";
      state.authenticationProblem = null;
      retireBridgeSocket(socket, { reconnect: true });
      return;
    }
    retireBridgeSocket(socket, { reconnect: true });
  };
  socket.onerror = () => undefined;
}

function scheduleReconnect() {
  if (state.reconnectTimer) return;
  const delay = Math.min(BRIDGE_RECONNECT_BASE_MS * (2 ** Math.min(state.reconnectAttempt, 4)), BRIDGE_RECONNECT_MAX_MS);
  state.reconnectAttempt = Math.min(state.reconnectAttempt + 1, 5);
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    void connectBridge();
  }, delay);
}

const MORROW_REFUSAL_TOKEN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

function problem(code, message, recoverable = false, refusal = undefined) {
  // A request Morrow refused before sending carries Morrow's own name for that
  // reason, so the person is told what to correct rather than only that nothing
  // was sent. The code itself stays the shared one, because that is what frees
  // the target for another attempt.
  const named = typeof refusal === "string" && refusal.length <= 100 && MORROW_REFUSAL_TOKEN.test(refusal) ? refusal : null;
  return { schema: "morrow.bridge.problem.v1", code, message, recoverable, ...(named && named !== code ? { refusal: named } : {}) };
}

// One plain sentence for each stable connector failure code. A code a later build adds still
// reaches the assistant unchanged, so a support conversation starts from the word it saw.
const CONNECTOR_ERROR_SENTENCES = Object.freeze({
  canvas_session_expired: "Canvas signed you out. Sign in to Canvas again, then ask your assistant again.",
  canvas_read_failed: "Canvas did not answer this read. Try again in a moment.",
  canvas_write_response_unknown: "Morrow could not confirm this change. Check the course before trying again.",
  canvas_course_http_403: "Canvas refused this action for this account.",
  moodle_session_expired: "Moodle signed you out. Sign in to Moodle again, then ask your assistant again.",
  moodle_capability_denied: "This Moodle account is not allowed to do that. Ask a Moodle administrator for access.",
  moodle_ajax_failed: "Moodle did not answer this step. Try again in a moment.",
});

function errorMessage(value) {
  if (typeof value === "string") return CONNECTOR_ERROR_SENTENCES[value] || value;
  try {
    return JSON.stringify(value);
  } catch {
    return "Canvas returned an unreadable error.";
  }
}

function withoutPrivateAttachment(value) {
  if (Array.isArray(value)) return value.map(withoutPrivateAttachment);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !["privateAttachment", "privateAttachments", "privateConversation", "bytes_base64", "upload_url", "upload_params", "download_url", "confirmation_url"].includes(key))
    .map(([key, entry]) => [key, withoutPrivateAttachment(entry)]));
}

function sendResult(command, ok, result, failure) {
  const active = state.bridgeCommands.get(command.requestId);
  if (active?.command === command) {
    if (!bridgeCommandOwned(active, command)) return;
    if (active.resultSent) return;
    active.resultSent = true;
  }
  if (!state.socket || state.socket.readyState !== WebSocket.OPEN || command.generation !== state.generation) return;
  state.socket.send(serializeBridgeResult(command, ok, result, failure));
}

function bridgeCommandOwned(active, command) {
  return active?.command === command
    && active.socket === state.socket
    && active.socket?.readyState === WebSocket.OPEN
    && active.bridgeGeneration === state.generation
    && command.generation === active.bridgeGeneration
    && active.authorityGeneration === state.courseDataAuthorityGeneration;
}

async function bridgeCommandCancelled(command) {
  const active = state.bridgeCommands.get(command.requestId);
  if (!bridgeCommandOwned(active, command) || active.cancelled === true
    || !Number.isSafeInteger(command.expiresAt) || command.expiresAt <= Date.now()) return true;
  if (!await courseDataAuthorityCurrent(active.authorityGeneration)) return true;
  return !bridgeCommandOwned(active, command) || active.cancelled === true
    || !Number.isSafeInteger(command.expiresAt) || command.expiresAt <= Date.now();
}

function markBridgeEffectPossible(command) {
  const active = state.bridgeCommands.get(command.requestId);
  if (!bridgeCommandOwned(active, command) || active.cancelled === true) return false;
  active.effectPossible = true;
  return true;
}

function bridgeCommandEffectPossible(command) {
  const active = state.bridgeCommands.get(command.requestId);
  return active?.command === command && active.effectPossible === true;
}

function bridgeCommandEndedAfterEffect(command) {
  return state.bridgeCommands.get(command.requestId)?.cancelled === true && bridgeCommandEffectPossible(command);
}

async function bindingFor(id, { fresh = false, lease = null } = {}) {
  const { bindings = [], siteAnchors = [] } = await storage();
  const binding = id ? bindings.find((candidate) => candidate.sourceBindingId === id)
    : bindings.length === 1 ? bindings[0] : null;
  if (!binding) return null;
  const anchor = anchorForBinding(binding, siteAnchors);
  if (!anchor) return { ...binding, runtimeVerified: false };
  const runtimeVerified = binding.runtimeVerified && await siteAnchorMatches(anchor, { fresh, lease });
  return { ...materializeBinding(binding, anchor), runtimeVerified };
}

/** The accepted receipts held in this browser session, oldest first, each with the moment its command was prepared. */
function storedUsedReceipts(value) {
  return Array.isArray(value)
    ? value.flatMap((entry) => (typeof entry === "string" && entry
      ? [{ id: entry, at: 0 }]
      : typeof entry?.id === "string" && entry.id && Number.isSafeInteger(entry.at) ? [{ id: entry.id, at: entry.at }] : []))
    : [];
}

/**
 * Accepts one reviewed change exactly once, and answers with the reason when it will not.
 *
 * The record holds the newest USED_EFFECT_RECEIPT_LIMIT receipts. Dropping the oldest one on its
 * own would let that change through a second time, so every drop also raises a mark that never
 * falls: the moment the newest dropped command was prepared. A command prepared at or before that
 * mark is refused, because Morrow no longer holds the record that would prove it is new.
 */
async function reserveReceiptNow(command) {
  if (command.kind !== "invoke_write") return null;
  const receipt = command.outerGrant?.effectReceiptId;
  const preparedAt = Number.isSafeInteger(command.createdAt) ? command.createdAt : null;
  if (!receipt || preparedAt === null) {
    return problem("effect_receipt_refused", "The provider effect receipt is missing or was already used.", false);
  }
  const area = discoveryArea();
  const stored = await area.get(["usedEffectReceipts", "usedEffectReceiptFloorAt"]);
  const invalidation = await chrome.storage.local.get("effectReceiptInvalidatedBefore");
  const used = storedUsedReceipts(stored.usedEffectReceipts);
  const floorAt = Math.max(
    Number.isSafeInteger(stored.usedEffectReceiptFloorAt) ? stored.usedEffectReceiptFloorAt : 0,
    Number.isSafeInteger(invalidation.effectReceiptInvalidatedBefore) ? invalidation.effectReceiptInvalidatedBefore : 0,
  );
  if (used.some((entry) => entry.id === receipt)) {
    return problem("effect_receipt_refused", "The provider effect receipt is missing or was already used.", false);
  }
  if (preparedAt <= floorAt) {
    return problem("effect_receipt_refused", "Morrow no longer holds the record of the changes from when this one was prepared, so it did not send it.", false);
  }
  const kept = [...used, { id: receipt, at: preparedAt }];
  const dropped = kept.splice(0, Math.max(0, kept.length - USED_EFFECT_RECEIPT_LIMIT));
  await area.set({
    usedEffectReceipts: kept,
    usedEffectReceiptFloorAt: dropped.reduce((mark, entry) => Math.max(mark, entry.at), floorAt),
  });
  return null;
}

async function executeCanvas(binding, operation, args, expiresAt, allowedTestStudentId) {
  let sent = false;
  try {
    const listResumeState = await claimCanvasListContinuation(binding, operation, args);
    const message = {
      type: "morrow_canvas_execute",
      operation: { ...operation, morrowCourseTarget: canvasOperationAdmission(operation).courseTarget, morrowAuthority: canvasOperationAdmission(operation).authority },
      arguments: args,
      principalId: binding.principalId,
      expiresAt,
      courseId: binding.courseId,
      ...(listResumeState ? { listResumeState } : {}),
      ...(allowedTestStudentId ? { allowedTestStudentId } : {}),
    };
    // A bound Canvas page normally already has Morrow's listener. Reads may
    // use it directly, which keeps a transient scripting-injection failure from
    // turning an otherwise healthy course read into a false local refusal.
    if (operation.readOnly) {
      try {
        const existing = await chrome.tabs.sendMessage(binding.tabId, message, { frameId: 0 });
        if (existing !== undefined && existing !== null) {
          return await issueCanvasListContinuation(binding, operation, args, existing);
        }
      } catch {}
    }
    await chrome.scripting.executeScript({ target: { tabId: binding.tabId, frameIds: [0] }, files: ["src/canvas-content.js"] });
    sent = true;
    const result = await chrome.tabs.sendMessage(binding.tabId, message, { frameId: 0 });
    return await issueCanvasListContinuation(binding, operation, args, result);
  } catch (error) {
    const code = String(error?.message || error) === "canvas_pagination_resume_refused"
      ? "canvas_pagination_resume_refused"
      : sent && !operation.readOnly ? "canvas_write_response_unknown" : "canvas_read_interrupted";
    return { ok: false, sent, outcomeUnknown: sent && !operation.readOnly, error: code };
  }
}

function sameCanvasConversationBinding(left, right) {
  return right?.runtimeVerified === true
    && left?.origin === right.origin
    && left?.courseId === right.courseId
    && left?.principalId === right.principalId
    && left?.principalFingerprint === right.principalFingerprint
    && left?.sessionGeneration === right.sessionGeneration;
}

/**
 * The only route-less Canvas write admitted by this worker. The payload is
 * private, has already been matched to one official Inbox operation, and is
 * executed in Canvas's MAIN world so it can re-check membership and thread
 * context immediately before its one POST.
 */
async function executeCanvasConversation(binding, operation, privateConversation, expiresAt) {
  const payload = normalizeCanvasConversationPrivatePayload(privateConversation);
  if (!payload || !canvasConversationOperationMatches(operation, payload)) {
    return { ok: false, sent: false, error: "canvas_conversation_private_payload_refused" };
  }
  let result;
  try {
    const [execution] = await chrome.scripting.executeScript({
      target: { tabId: binding.tabId, frameIds: [0] },
      world: "MAIN",
      func: executeCanvasConversationInPage,
      args: [JSON.stringify({
        binding: {
          origin: binding.origin,
          courseId: binding.courseId,
          principalId: binding.principalId,
          sessionGeneration: binding.sessionGeneration,
        },
        payload,
        expiresAt,
      })],
    });
    result = execution?.result || { ok: false, sent: true, outcomeUnknown: true, error: "canvas_conversation_result_missing" };
  } catch {
    return { ok: false, sent: true, outcomeUnknown: true, error: "canvas_conversation_execution_interrupted" };
  }
  // This reading decides whether the message that was just sent can be trusted, so it probes the
  // course site again rather than reading a match kept for the request before it.
  const current = await bindingFor(binding.sourceBindingId, { fresh: true }).catch(() => null);
  if (!sameCanvasConversationBinding(binding, current)) {
    return result?.sent === true
      ? { ok: false, sent: true, outcomeUnknown: true, error: "canvas_conversation_binding_changed" }
      : { ok: false, sent: false, error: "canvas_conversation_binding_changed" };
  }
  return result;
}

function clearItemBankCredentialsForTab(tabId) {
  pendingItemBankLaunches.delete(tabId);
  for (const [key, credential] of itemBankCredentials) {
    if (credential.tabId === tabId) itemBankCredentials.delete(key);
  }
}

async function currentItemBankLaunch(binding, deadline) {
  try {
    if (!commandDeadlineCurrent(deadline)) return null;
    await chrome.scripting.executeScript({ target: { tabId: binding.tabId, frameIds: [0] }, files: ["src/canvas-content.js"] });
    if (!commandDeadlineCurrent(deadline)) return null;
    const result = await chrome.tabs.sendMessage(binding.tabId, {
      type: "morrow_canvas_item_bank_tabs",
      courseId: binding.courseId,
    }, { frameId: 0 });
    // A session that ended at the school's sign-in provider is not a missing deployment. Keep
    // the exact state so the caller can report it instead of launching a tab that cannot work.
    if (result?.ok !== true && result?.error === "canvas_session_expired") return { error: result.error };
    if (result?.ok !== true || result.profile?.origin !== binding.origin || result.profile?.id !== binding.principalId
      || result.course?.id !== binding.courseId) return null;
    return itemBankLaunchFromCourseTabs(absoluteItemBankTabUrls(result.tabs, binding.origin), binding.origin, binding.courseId);
  } catch {
    return null;
  }
}

async function freshItemBankContext(binding, operation, expiresAt) {
  const deadline = boundedCommandDeadline(expiresAt, ITEM_BANK_CREDENTIAL_WAIT_MS);
  if (!deadline) return { error: "item_bank_operation_timeout" };
  const tab = await chrome.tabs.get(binding.tabId).catch(() => null);
  if (!commandDeadlineCurrent(deadline)) return { error: "item_bank_operation_timeout" };
  let tabUrl;
  try { tabUrl = new URL(tab?.url || ""); } catch { tabUrl = null; }
  if (!tabUrl || tabUrl.origin !== binding.origin
    || tabUrl.pathname.match(/^\/courses\/([1-9][0-9]{0,18})(?:\/|$)/)?.[1] !== binding.courseId) {
    return { error: "item_bank_launch_context_required" };
  }
  const deployment = await currentItemBankLaunch(binding, deadline);
  if (!commandDeadlineCurrent(deadline)) return { error: "item_bank_operation_timeout" };
  if (deployment?.error) return { error: deployment.error };
  if (!deployment) return { error: "item_bank_deployment_unavailable" };
  const { externalToolId, launchUrl } = deployment;
  const native = deployment.native === true;
  const launchedAt = Date.now();
  const launchNonce = crypto.randomUUID();
  const launchTab = await chrome.tabs.create({ active: false, windowId: tab.windowId }).catch(() => null);
  if (!Number.isInteger(launchTab?.id)) return { error: "item_bank_launch_failed" };
  const launchTabId = launchTab.id;
  if (!commandDeadlineCurrent(deadline)) return { tabId: launchTabId, error: "item_bank_operation_timeout" };
  if (!native) {
    pendingItemBankLaunches.set(launchTabId, { tabId: launchTabId, canvasLocalContextId: binding.courseId, externalToolId, launchUrl, launchNonce, launchedAt });
  }
  try {
    await chrome.tabs.update(launchTabId, { url: launchUrl });
  } catch {
    clearItemBankCredentialsForTab(launchTabId);
    return { tabId: launchTabId, error: "item_bank_launch_failed" };
  }
  if (native) {
    while (Date.now() < deadline) {
      const frames = await chrome.webNavigation.getAllFrames({ tabId: launchTabId }).catch(() => []);
      const topFrames = frames.filter((frame) => frame?.frameId === 0 && frame?.url === launchUrl);
      if (topFrames.length > 1 || itemBankFrameIds(frames).length > 0) {
        return { tabId: launchTabId, error: "item_bank_context_ambiguous" };
      }
      if (topFrames.length === 1) {
        try {
          const [probe] = await chrome.scripting.executeScript({
            target: { tabId: launchTabId, frameIds: [0] },
            world: "MAIN",
            func: executeItemBankInPage,
            args: [JSON.stringify({ operation, principalId: binding.principalId, canvasOrigin: binding.origin, courseId: binding.courseId, contextOnly: true, expiresAt })],
          });
          if (probe?.result?.matched === true && probe.result.ok === true) {
            return { tabId: launchTabId, frameId: 0, native: true };
          }
          if (probe?.result?.matched === false) {
            return { tabId: launchTabId, error: "item_bank_context_not_established" };
          }
          if (probe?.result?.error && probe.result.error !== "item_bank_credential_unavailable") {
            return { tabId: launchTabId, error: probe.result.error };
          }
        } catch {}
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(1, deadline - Date.now()))));
    }
    return { tabId: launchTabId, error: "item_bank_credential_unavailable" };
  }
  while (Date.now() < deadline) {
    const launch = pendingItemBankLaunches.get(launchTabId);
    if (launch?.ambiguous === true) return { tabId: launchTabId, error: "item_bank_context_ambiguous" };
    const frames = await chrome.webNavigation.getAllFrames({ tabId: launchTabId }).catch(() => []);
    const frameIds = itemBankFrameIds(frames);
    if (frameIds.length > 1) return { tabId: launchTabId, error: "item_bank_context_ambiguous" };
    const requiredOrigins = itemBankPermissionOrigins(frames, binding.origin);
    if (frameIds.length === 1 && requiredOrigins.length !== 2) {
      return { tabId: launchTabId, error: "item_bank_context_ambiguous" };
    }
    if (requiredOrigins.length === 2 && !await chrome.permissions.contains({ origins: requiredOrigins })) {
      return { tabId: launchTabId, error: "item_bank_quiz_origin_access_required" };
    }
    const usable = [];
    for (const frameId of frameIds) {
      const frame = frames.find((candidate) => candidate.frameId === frameId);
      const apiOrigin = itemBankApiOriginForFrame(frame?.url);
      const credential = usableItemBankCredential(
        itemBankCredentials.get(itemBankCredentialKey(launchTabId, frameId)),
        { tabId: launchTabId, frameId, apiOrigin, canvasLocalContextId: binding.courseId, externalToolId, launchUrl, launchNonce, launchedAt },
      );
      if (credential) usable.push({ frameId, credential });
    }
    if (usable.length === 1) return { tabId: launchTabId, ...usable[0] };
    if (usable.length > 1) return { tabId: launchTabId, error: "item_bank_context_ambiguous" };
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(1, deadline - Date.now()))));
  }
  clearItemBankCredentialsForTab(launchTabId);
  return { tabId: launchTabId, error: "item_bank_credential_not_captured" };
}

/**
 * The same payload with every media element a finding names replaced by one
 * that carries no problem. It exists so the payload contract's media pass
 * cannot hide the rules after it when a media problem is judged elsewhere. It
 * is only ever validated: nothing rewritten here is sent to Canvas.
 */
const HELD_MEDIA_ELEMENT = '<img alt="" src="https://morrow.invalid/held-media">';
const HELD_MEDIA_MAX_DEPTH = 32;

function withoutMediaElements(value, findings) {
  const tags = [...new Set(findings.map((finding) => finding.tag).filter(Boolean))];
  if (tags.length === 0) return value;
  const replace = (node, depth) => {
    if (depth > HELD_MEDIA_MAX_DEPTH) return node;
    if (typeof node === "string") {
      let text = node;
      for (const tag of tags) text = text.split(tag).join(HELD_MEDIA_ELEMENT);
      return text;
    }
    if (Array.isArray(node)) return node.map((member) => replace(member, depth + 1));
    if (node && typeof node === "object") {
      return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, replace(child, depth + 1)]));
    }
    return node;
  };
  return replace(value, 0);
}

async function executeItemBank(binding, operation, args, expiresAt) {
  if (!boundedCommandDeadline(expiresAt, ITEM_BANK_CREDENTIAL_WAIT_MS)) {
    return { ok: false, sent: false, error: "item_bank_operation_timeout" };
  }
  let context;
  try {
    let payloadContractSha256;
    // A guarded image repair carries no question: the Item Banks frame reads the stored question
    // and changes one alt attribute in it, so there is no sent question for this worker to judge.
    if (["create_item", "update_item"].includes(operation.nickname) && args?.morrow_item_bank_guard === undefined) {
      const item = args?.item && typeof args.item === "object" && !Array.isArray(args.item) && args.item.item
        ? args.item.item : args?.item;
      // A create is judged on its own, so every media problem in it refuses
      // here. A change to a question the bank already holds is judged against
      // that question, and this worker does not hold it: only the Item Banks
      // frame reads the stored question immediately before the write, so the
      // frame decides which media problems the change would add. A finding that
      // names no element still refuses here, because unreadable markup can
      // never be matched against a stored element.
      const findings = itemBankMediaFindings(item);
      const absolute = operation.nickname === "create_item" ? findings[0] : findings.find((finding) => !finding.tag);
      if (absolute) return { ok: false, sent: false, error: `item_bank_payload_${absolute.reason}` };
      // The payload contract checks media first and stops at the first problem,
      // so a deferred media problem would hide every rule after it. The
      // contract therefore runs over a copy with the media elements replaced by
      // one that carries no problem: every rule that is not about media keeps
      // refusing here exactly as before. Only this copy is validated; the
      // payload sent to Canvas is never rewritten.
      const reason = completeQuizItemPayloadReason(withoutMediaElements(item, findings));
      if (reason) return { ok: false, sent: false, error: `item_bank_payload_${reason}` };
      payloadContractSha256 = await sha256(stableJson(args.item));
    }
    // Reload the exact course Item Banks launch for every operation. The prior
    // credential is cleared first, and only a quiz-api request observed after
    // this launch can authorize the read. The request payload is injected only
    // after one exact frame has proved its principal and numeric course.
    if (!commandDeadlineCurrent(expiresAt)) return { ok: false, sent: false, error: "item_bank_operation_timeout" };
    context = await freshItemBankContext(binding, operation, expiresAt);
    if (context.error) return { ok: false, sent: false, error: context.error };
    if (!commandDeadlineCurrent(expiresAt)) return { ok: false, sent: false, error: "item_bank_operation_timeout" };
    const [probe] = await chrome.scripting.executeScript({
      target: { tabId: context.tabId, frameIds: [context.frameId] },
      world: "MAIN",
      func: executeItemBankInPage,
      args: [JSON.stringify({ operation, principalId: binding.principalId, canvasOrigin: binding.origin, courseId: binding.courseId, contextOnly: true, expiresAt })],
    });
    if (probe?.result?.matched !== true) return { ok: false, sent: false, error: "item_bank_context_not_established" };
    if (!commandDeadlineCurrent(expiresAt)) return { ok: false, sent: false, error: "item_bank_operation_timeout" };
    try {
      const executionInput = {
        operation,
        arguments: args,
        principalId: binding.principalId,
        canvasOrigin: binding.origin,
        courseId: binding.courseId,
        expiresAt,
        ...(context.credential ? {
          credential: {
            apiOrigin: context.credential.apiOrigin,
            token: context.credential.token,
            authType: context.credential.authType,
            contextUuid: context.credential.contextUuid,
            canvasLocalContextId: context.credential.canvasLocalContextId,
            externalToolId: context.credential.externalToolId,
            launchUrl: context.credential.launchUrl,
            launchNonce: context.credential.launchNonce,
            launchedAt: context.credential.launchedAt,
            capturedAt: context.credential.capturedAt,
          },
        } : {}),
        ...(payloadContractSha256 ? { payloadContractSha256 } : {}),
      };
      const [execution] = await chrome.scripting.executeScript({
        target: { tabId: context.tabId, frameIds: [context.frameId] },
        world: context.credential ? "ISOLATED" : "MAIN",
        func: executeItemBankInPage,
        args: [JSON.stringify(executionInput)],
      });
      return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "item_bank_result_missing" };
    } catch {
      return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "item_bank_execution_interrupted" };
    }
  } catch {
    return { ok: false, sent: false, error: "item_bank_execution_failed" };
  } finally {
    if (Number.isInteger(context?.tabId)) {
      clearItemBankCredentialsForTab(context.tabId);
      await chrome.tabs.remove(context.tabId).catch(() => {});
    }
  }
}

async function freshQuizBankBuilderContext(binding, assignmentId, operation, args, verifiedBankSha256, expiresAt) {
  const deadline = boundedCommandDeadline(expiresAt, ITEM_BANK_CREDENTIAL_WAIT_MS);
  if (!deadline) return { error: "quiz_bank_operation_timeout" };
  const tab = await chrome.tabs.get(binding.tabId).catch(() => null);
  if (!commandDeadlineCurrent(deadline)) return { error: "quiz_bank_operation_timeout" };
  let currentUrl;
  try { currentUrl = new URL(tab?.url || ""); } catch { currentUrl = null; }
  if (!currentUrl || currentUrl.origin !== binding.origin
    || currentUrl.pathname.match(/^\/courses\/([1-9][0-9]{0,18})(?:\/|$)/)?.[1] !== binding.courseId) {
    return { error: "quiz_bank_launch_context_required" };
  }
  const launchUrl = `${binding.origin}/courses/${binding.courseId}/assignments/${assignmentId}?display=borderless`;
  const launchTab = await chrome.tabs.create({ active: false, windowId: tab.windowId }).catch(() => null);
  if (!Number.isInteger(launchTab?.id)) return { error: "quiz_bank_launch_failed" };
  const tabId = launchTab.id;
  if (!commandDeadlineCurrent(deadline)) return { tabId, error: "quiz_bank_operation_timeout" };
  try {
    await chrome.tabs.update(tabId, { url: launchUrl });
  } catch {
    return { tabId, error: "quiz_bank_launch_failed" };
  }
  const nativeBuildPath = new RegExp(`^/courses/${binding.courseId}/assignments/${assignmentId}/build/[1-9][0-9]{0,18}$`);
  while (Date.now() < deadline) {
    const frames = await chrome.webNavigation.getAllFrames({ tabId }).catch(() => []);
    const frameIds = itemBankFrameIds(frames);
    if (frameIds.length > 1) return { tabId, error: "quiz_bank_builder_context_ambiguous" };
    // Canvas can render the builder natively on its own origin, with no quiz-lti frame.
    let topUrl;
    try { topUrl = new URL(frames.find((frame) => frame?.frameId === 0)?.url || ""); } catch { topUrl = null; }
    if (frameIds.length === 0 && topUrl?.origin === binding.origin && nativeBuildPath.test(topUrl.pathname)) {
      try {
        const [probe] = await chrome.scripting.executeScript({
          target: { tabId, frameIds: [0] },
          world: "MAIN",
          func: executeQuizBankDrawInPage,
          args: [JSON.stringify({ operation, arguments: args, canvasOrigin: binding.origin, courseId: binding.courseId, assignmentId, contextOnly: true, expiresAt })],
        });
        if (probe?.result?.matched === true && probe.result.ok === true) {
          return { tabId, frameId: 0, launchUrl, verifiedBankSha256 };
        }
        if (probe?.result?.matched === true && !["quiz_bank_builder_credential_unavailable", "quiz_bank_builder_context_ambiguous"].includes(probe.result.error)) {
          return { tabId, error: probe.result.error || "quiz_bank_builder_context_unverified" };
        }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(1, deadline - Date.now()))));
      continue;
    }
    const requiredOrigins = itemBankPermissionOrigins(frames, binding.origin);
    if (frameIds.length === 1 && requiredOrigins.length !== 2) {
      return { tabId, error: "quiz_bank_builder_context_ambiguous" };
    }
    if (requiredOrigins.length === 2 && !await chrome.permissions.contains({ origins: requiredOrigins })) {
      return { tabId, error: "item_bank_quiz_origin_access_required" };
    }
    if (frameIds.length === 1) {
      try {
        const [probe] = await chrome.scripting.executeScript({
          target: { tabId, frameIds },
          world: "MAIN",
          func: executeQuizBankDrawInPage,
          args: [JSON.stringify({
            operation,
            arguments: args,
            canvasOrigin: binding.origin,
            courseId: binding.courseId,
            assignmentId,
            contextOnly: true,
            expiresAt,
          })],
        });
        if (probe?.result?.matched === true && probe.result.ok === true) {
          return { tabId, frameId: frameIds[0], launchUrl, verifiedBankSha256 };
        }
        if (probe?.result?.matched === true && !["quiz_bank_builder_credential_unavailable", "quiz_bank_builder_context_ambiguous"].includes(probe.result.error)) {
          return { tabId, error: probe.result.error || "quiz_bank_builder_context_unverified" };
        }
      } catch {}
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(1, deadline - Date.now()))));
  }
  return { tabId, error: "quiz_bank_builder_credential_unavailable" };
}

async function executeQuizBankDraw(binding, operation, args, expiresAt) {
  if (!boundedCommandDeadline(expiresAt, ITEM_BANK_CREDENTIAL_WAIT_MS)) {
    return { ok: false, sent: false, error: "quiz_bank_operation_timeout" };
  }
  const assignmentId = decimalId(args?.assignment_id);
  if (!assignmentId || String(args?.course_id) !== binding.courseId) {
    return { ok: false, sent: false, error: "quiz_bank_course_assignment_mismatch" };
  }
  let verifiedBankSha256;
  let verifiedEntrySha256;
  if (!operation.readOnly) {
    const api = await catalog();
    const getBank = api.operations.find((candidate) => candidate.toolName === "canvas_item_bank_get_bank");
    if (!getBank || !decimalId(args?.bank_id)) return { ok: false, sent: false, error: "quiz_bank_bank_contract_missing" };
    const bank = await executeItemBank(binding, getBank, { course_id: binding.courseId, bank_id: String(args.bank_id) }, expiresAt);
    if (!bank?.ok || typeof bank.snapshotSha256 !== "string") {
      return { ok: false, sent: false, error: "quiz_bank_bank_unreadable" };
    }
    verifiedBankSha256 = bank.snapshotSha256;
    if (operation.nickname === "attach_bank_entry_to_quiz" || decimalId(args?.bank_entry_id)) {
      const getEntry = api.operations.find((candidate) => candidate.toolName === "canvas_item_bank_get_entry");
      if (!getEntry || !decimalId(args?.bank_entry_id)) return { ok: false, sent: false, error: "quiz_bank_entry_contract_missing" };
      const entry = await executeItemBank(binding, getEntry, {
        course_id: binding.courseId,
        bank_id: String(args.bank_id),
        bank_entry_id: String(args.bank_entry_id),
      }, expiresAt);
      if (!entry?.ok || typeof entry.snapshotSha256 !== "string") {
        return { ok: false, sent: false, error: "quiz_bank_entry_unreadable" };
      }
      verifiedEntrySha256 = entry.snapshotSha256;
    }
  }
  let context;
  try {
    context = await freshQuizBankBuilderContext(binding, assignmentId, operation, args, verifiedBankSha256, expiresAt);
    if (context.error) return { ok: false, sent: false, error: context.error };
    if (!commandDeadlineCurrent(expiresAt)) return { ok: false, sent: false, error: "quiz_bank_operation_timeout" };
    const [execution] = await chrome.scripting.executeScript({
      target: { tabId: context.tabId, frameIds: [context.frameId] },
      world: "MAIN",
      func: executeQuizBankDrawInPage,
      args: [JSON.stringify({
        operation,
        arguments: args,
        canvasOrigin: binding.origin,
        courseId: binding.courseId,
        assignmentId,
        verifiedBankSha256,
        verifiedEntrySha256,
        expiresAt,
      })],
    });
    return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "quiz_bank_result_missing" };
  } catch {
    return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "quiz_bank_execution_interrupted" };
  } finally {
    if (Number.isInteger(context?.tabId)) await chrome.tabs.remove(context.tabId).catch(() => {});
  }
}

async function executeOperation(binding, operation, args, expiresAt, privateAttachment, privateConversation, privateAttachments, allowedTestStudentId) {
  if (Number.isInteger(binding?.tabId)) await wakeAnchorTab(binding.tabId).catch(() => undefined);
  const finishMoodleDrafts = async (func, payload, missing) => {
    if (privateAttachment?.routeGenerationOnly === true
      || (Array.isArray(privateAttachments) && privateAttachments.some((entry) => entry?.routeGenerationOnly === true))) {
      const [execution] = await chrome.scripting.executeScript({
        target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func,
        args: [JSON.stringify(payload)],
      });
      return execution?.result || missing;
    }
    const files = [...(privateAttachment ? [privateAttachment] : []), ...(Array.isArray(privateAttachments) ? privateAttachments : [])]
      .filter((entry) => entry && typeof entry.bytes_base64 === "string" && entry.manifest);
    const [sessionExecution] = await chrome.scripting.executeScript({
      target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleDraftSessionInPage,
    });
    const session = sessionExecution?.result;
    if (!session || session.origin !== binding.origin || session.siteUrl !== binding.siteUrl || typeof session.sesskey !== "string") {
      return { ok: false, sent: false, error: "moodle_binding_mismatch" };
    }
    const channel = bridgeNonce();
    const listener = chrome.scripting.executeScript({
      target: { tabId: binding.tabId, frameIds: [0] }, world: "ISOLATED", func: executeMoodleDraftUploadInPage,
      args: [JSON.stringify({ mode: "listen", channel, files, sesskey: session.sesskey, expiresAt, origin: session.origin })],
    });
    await chrome.scripting.executeScript({
      target: { tabId: binding.tabId, frameIds: [0] }, world: "ISOLATED",
      func: (encoded) => new Promise((resolve, reject) => {
        const name = JSON.parse(encoded);
        const started = Date.now();
        const timer = setInterval(() => {
          if (document.documentElement?.getAttribute("data-morrow-draft-listener") === name) {
            clearInterval(timer);
            resolve(true);
          } else if (Date.now() - started > 5_000) {
            clearInterval(timer);
            reject(new Error("moodle_extension_upload_failed"));
          }
        }, 10);
      }),
      args: [JSON.stringify(channel)],
    });
    const pagePayload = { ...payload, extensionOwnsBytes: true, draftUploadChannel: channel };
    delete pagePayload.privateAttachment;
    delete pagePayload.privateAttachments;
    try {
      const [execution] = await chrome.scripting.executeScript({
        target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func,
        args: [JSON.stringify(pagePayload)],
      });
      return execution?.result || missing;
    } finally {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "ISOLATED",
          func: (encoded) => { const name = JSON.parse(encoded); document.dispatchEvent(new CustomEvent("morrow-draft-upload-close", { detail: { channel: name } })); },
          args: [JSON.stringify(channel)],
        });
      } catch {}
      await listener.catch(() => {});
    }
  };
  if (operation.provider === "canvas" && operation.key === CANVAS_CLASSIC_QUIZ_SUBMISSION_SUMMARY_OPERATION_KEY) {
    if (operation.toolName !== "canvas_get_classic_quiz_submission_summary" || !operation.readOnly
      || privateAttachment !== undefined || privateConversation !== undefined) {
      return { ok: false, sent: false, error: "canvas_classic_quiz_submission_summary_arguments_invalid" };
    }
    try {
      const [execution] = await chrome.scripting.executeScript({
        target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeCanvasClassicQuizSubmissionSummaryInPage,
        args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
      });
      return execution?.result || { ok: false, sent: false, error: "canvas_classic_quiz_submission_summary_result_missing" };
    } catch {
      return { ok: false, sent: false, error: "canvas_classic_quiz_submission_summary_execution_interrupted" };
    }
  }
  if (operation.provider === "canvas" && CANVAS_COURSE_SUMMARY_OPERATIONS.has(operation.key)) {
    const prefix = operation.key === "canvas.api.v1.course.assignment.submissions.aggregate.read.v1"
      ? "canvas_assignment_submission_summary"
      : operation.key === "canvas.api.v1.course.gradebook.aggregate.read.v1"
        ? "canvas_course_gradebook_summary"
        : "canvas_course_activity_summary";
    if (operation.toolName !== CANVAS_COURSE_SUMMARY_OPERATIONS.get(operation.key) || !operation.readOnly
      || privateAttachment !== undefined || privateConversation !== undefined) {
      return { ok: false, sent: false, error: `${prefix}_arguments_invalid` };
    }
    try {
      const [execution] = await chrome.scripting.executeScript({
        target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeCanvasCourseSummaryInPage,
        args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
      });
      return execution?.result || { ok: false, sent: false, error: `${prefix}_result_missing` };
    } catch {
      return { ok: false, sent: false, error: `${prefix}_execution_interrupted` };
    }
  }
  if (operation.provider === "canvas" && operation.key === CANVAS_FILE_SIGNALS_OPERATION_KEY) {
    if (privateAttachment !== undefined || privateConversation !== undefined) {
      return { ok: false, sent: false, error: "canvas_file_signals_arguments_invalid" };
    }
    return await executeCanvasCourseFileSignals(binding, operation, args, expiresAt);
  }
  if (operation.provider === "moodle") {
    if (operation.key === PRIVATE_MOODLE_ENROLMENT_CANDIDATE_OPERATION_KEY) {
      if (operation.toolName !== PRIVATE_MOODLE_ENROLMENT_CANDIDATE_TOOL || !operation.readOnly || operation.morrowPrivate !== true
        || privateAttachment !== undefined || privateAttachments !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_enrolment_candidate_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleEnrolmentCandidateInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_enrolment_candidate_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_enrolment_candidate_execution_interrupted" };
      }
    }
    const courseReportRead = MOODLE_COURSE_REPORT_READ_OPERATIONS.get(operation.key);
    if (courseReportRead) {
      if (operation.toolName !== courseReportRead.toolName || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: `${courseReportRead.prefix}_arguments_invalid` };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleCourseReportReadInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: `${courseReportRead.prefix}_result_missing` };
      } catch {
        return { ok: false, sent: false, error: `${courseReportRead.prefix}_execution_interrupted` };
      }
    }
    const siteAdministrationRead = MOODLE_SITE_ADMINISTRATION_READ_OPERATIONS.get(operation.key);
    if (siteAdministrationRead) {
      if (operation.toolName !== siteAdministrationRead.toolName || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: `${siteAdministrationRead.prefix}_arguments_invalid` };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleSiteInventoryReadInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: `${siteAdministrationRead.prefix}_result_missing` };
      } catch {
        return { ok: false, sent: false, error: `${siteAdministrationRead.prefix}_execution_interrupted` };
      }
    }
    const activityContentRead = MOODLE_ACTIVITY_CONTENT_READ_OPERATIONS.get(operation.key);
    if (activityContentRead) {
      if (operation.toolName !== activityContentRead.toolName || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: `${activityContentRead.prefix}_arguments_invalid` };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleActivityContentReadInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: `${activityContentRead.prefix}_result_missing` };
      } catch {
        return { ok: false, sent: false, error: `${activityContentRead.prefix}_execution_interrupted` };
      }
    }
    const activityContentWrite = MOODLE_ACTIVITY_CONTENT_WRITE_OPERATIONS.get(operation.key);
    if (activityContentWrite) {
      if (operation.toolName !== activityContentWrite.toolName || operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: `${activityContentWrite.prefix}_arguments_invalid` };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleActivityContentInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: true, outcomeUnknown: true, error: `${activityContentWrite.prefix}_result_missing` };
      } catch {
        return { ok: false, sent: true, outcomeUnknown: true, error: `${activityContentWrite.prefix}_execution_interrupted` };
      }
    }
    if (operation.key === MOODLE_QUIZ_ATTEMPT_SUMMARY_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_quiz_attempt_summary" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_quiz_attempt_summary_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleQuizAttemptSummaryInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_quiz_attempt_summary_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_quiz_attempt_summary_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_QUIZ_ATTEMPT_DETAIL_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_quiz_attempt" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_quiz_attempt_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleQuizAttemptInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_quiz_attempt_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_quiz_attempt_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_QUIZ_MANUAL_GRADING_QUEUE_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_quiz_manual_grading_queue" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_quiz_manual_grading_queue_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleQuizManualGradingQueueInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_quiz_manual_grading_queue_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_quiz_manual_grading_queue_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_QUIZ_REGRADE_REPORT_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_quiz_regrade_report" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_quiz_regrade_report_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleQuizRegradeReportInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_quiz_regrade_report_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_quiz_regrade_report_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_FORUM_ACTIVITY_SUMMARY_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_forum_activity_summary" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_forum_activity_summary_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleForumActivitySummaryInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_forum_activity_summary_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_forum_activity_summary_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_QUESTION_BANK_IMPACT_SCOPE_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_question_bank_impact_scope" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_question_bank_impact_scope_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleQuestionBankImpactScopeInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_question_bank_impact_scope_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_question_bank_impact_scope_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_LESSON_PAGE_LIST_OPERATION_KEY) {
      if (operation.toolName !== "moodle_list_lesson_pages" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_lesson_pages_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleLessonPageListInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_lesson_pages_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_lesson_pages_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_LESSON_PAGE_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_lesson_page" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_lesson_page_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleLessonPageInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_lesson_page_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_lesson_page_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_SCORM_ATTEMPT_SUMMARY_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_scorm_attempt_summary" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_scorm_attempt_summary_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleScormAttemptSummaryInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_scorm_attempt_summary_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_scorm_attempt_summary_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_SCORM_LEARNER_REPORT_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_scorm_learner_report" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_scorm_learner_report_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleScormLearnerReportInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_scorm_learner_report_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_scorm_learner_report_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_GRADE_REPORT_SUMMARY_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_grade_report_summary" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_grade_report_summary_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleGradeReportSummaryInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_grade_report_summary_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_grade_report_summary_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_LEARNER_GRADE_REPORT_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_learner_grade_report" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_learner_grade_report_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleLearnerGradeReportInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_learner_grade_report_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_learner_grade_report_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_ASSIGNMENT_SUBMISSION_SUMMARY_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_assignment_submission_summary" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_assignment_submission_summary_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleAssignmentSubmissionSummaryInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_assignment_submission_summary_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_assignment_submission_summary_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_ASSIGNMENT_SUBMISSION_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_assignment_submission" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_assignment_submission_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleAssignmentSubmissionInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_assignment_submission_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_assignment_submission_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_ASSIGNMENT_FEEDBACK_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_assignment_feedback" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_assignment_feedback_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleAssignmentFeedbackInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_assignment_feedback_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_assignment_feedback_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_GROUP_MAP_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_course_groups" || !operation.readOnly || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_groups_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleCourseGroupsInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_groups_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_groups_execution_interrupted" };
      }
    }
    if (MOODLE_GROUPS_LIFECYCLE_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_groups_attachment_refused" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleGroupsLifecycleInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_groups_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_groups_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_COURSE_PARTICIPANTS_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_course_participants" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_course_participants_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleCourseParticipantsInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_course_participants_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_course_participants_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_ENROLMENT_METHODS_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_enrolment_methods" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_enrolment_methods_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleEnrolmentMethodsInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_enrolment_methods_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_enrolment_methods_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_PARTICIPANT_ENROLMENT_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_participant_enrolment" || !operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_participant_enrolment_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleParticipantEnrolmentInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_participant_enrolment_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_participant_enrolment_execution_interrupted" };
      }
    }
    if (MOODLE_ENROLMENT_WRITE_OPERATIONS.has(operation.key)) {
      if (operation.toolName !== MOODLE_ENROLMENT_WRITE_OPERATIONS.get(operation.key) || operation.readOnly
        || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_enrolment_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleEnrolmentInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        // A missing result after an enrolment or role change is an unknown
        // outcome, never a refusal, because the change may have been sent.
        return execution?.result || { ok: false, sent: true, outcomeUnknown: true, error: "moodle_enrolment_result_missing" };
      } catch {
        return { ok: false, sent: true, outcomeUnknown: true, error: "moodle_enrolment_execution_interrupted" };
      }
    }
    if (operation.key === MOODLE_FORUM_EXPORT_OPERATION_KEY) {
      if (operation.toolName !== "moodle_get_forum_posts" || !operation.readOnly || privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_forum_export_arguments_invalid" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleForumReadInPage,
          args: [JSON.stringify({ operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: false, error: "moodle_forum_export_result_missing" };
      } catch {
        return { ok: false, sent: false, error: "moodle_forum_export_execution_interrupted" };
      }
    }
    if (MOODLE_SCORM_WRITE_OPERATIONS.has(operation.key)) {
      const expectsAttachment = operation.key === "moodle.form.course.modedit.scorm.package.replace.write.v1";
      if (operation.toolName !== MOODLE_SCORM_WRITE_OPERATIONS.get(operation.key) || operation.readOnly
        || privateConversation !== undefined || (privateAttachment !== undefined) !== expectsAttachment) {
        return { ok: false, sent: false, error: "moodle_scorm_arguments_invalid" };
      }
      try {
        const scormPayload = { mode: "execute", operation, arguments: args, ...(privateAttachment ? { privateAttachment } : {}), binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt };
        if (privateAttachment) {
          return await finishMoodleDrafts(executeMoodleScormInPage, scormPayload, { ok: false, sent: true, outcomeUnknown: true, error: "moodle_scorm_result_missing" });
        }
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleScormInPage,
          // Chrome drops null object fields from scripting arguments unless they are serialized.
          args: [JSON.stringify(scormPayload)],
        });
        return execution?.result || { ok: false, sent: true, outcomeUnknown: true, error: "moodle_scorm_result_missing" };
      } catch {
        return { ok: false, sent: true, outcomeUnknown: true, error: "moodle_scorm_execution_interrupted" };
      }
    }
    if (MOODLE_H5P_OPERATION_KEYS.has(operation.key)) {
      const expectsAttachment = operation.key === "moodle.form.course.modedit.h5pactivity.create.write.v1"
        || operation.key === "moodle.form.course.modedit.h5pactivity.package.replace.write.v1";
      if (privateConversation !== undefined || (privateAttachment !== undefined) !== expectsAttachment) {
        return { ok: false, sent: false, error: "moodle_h5pactivity_arguments_invalid" };
      }
      try {
        const h5pPayload = { mode: "execute", operation, arguments: args, ...(privateAttachment ? { privateAttachment } : {}), binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt };
        if (privateAttachment) {
          return await finishMoodleDrafts(executeMoodleH5pInPage, h5pPayload, { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_h5pactivity_result_missing" });
        }
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleH5pInPage,
          // Chrome drops null object fields from scripting arguments unless they are serialized.
          args: [JSON.stringify(h5pPayload)],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_h5pactivity_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_h5pactivity_execution_interrupted" };
      }
    }
    if (MOODLE_FORUM_POST_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_forum_post_attachment_refused" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleForumPostInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_forum_post_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_forum_post_execution_interrupted" };
      }
    }
    if (MOODLE_GLOSSARY_WIKI_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) {
        return { ok: false, sent: false, error: "moodle_glossary_wiki_attachment_refused" };
      }
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleGlossaryWikiInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_glossary_wiki_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_glossary_wiki_execution_interrupted" };
      }
    }
    if (MOODLE_LTI_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) return { ok: false, sent: false, error: "moodle_lti_arguments_invalid" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleLtiInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_lti_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_lti_execution_interrupted" };
      }
    }
    if (MOODLE_BIGBLUEBUTTON_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) return { ok: false, sent: false, error: "moodle_bigbluebuttonbn_arguments_invalid" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleBigBlueButtonInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_bigbluebuttonbn_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_bigbluebuttonbn_execution_interrupted" };
      }
    }
    if (MOODLE_QBANK_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) return { ok: false, sent: false, error: "moodle_qbank_arguments_invalid" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleQbankInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_qbank_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_qbank_execution_interrupted" };
      }
    }
    if (MOODLE_QUIZ_STRUCTURE_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) return { ok: false, sent: false, error: "moodle_quiz_structure_arguments_invalid" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleQuizStructureInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_quiz_structure_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_quiz_structure_execution_interrupted" };
      }
    }
    if (MOODLE_ACTIVITY_LIFECYCLE_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) return { ok: false, sent: false, error: "moodle_activity_lifecycle_arguments_invalid" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleActivityLifecycleInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: true, outcomeUnknown: true, error: "moodle_activity_lifecycle_result_missing" };
      } catch {
        return { ok: false, sent: true, outcomeUnknown: true, error: "moodle_activity_lifecycle_execution_interrupted" };
      }
    }
    if (MOODLE_SECTION_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) return { ok: false, sent: false, error: "moodle_section_arguments_invalid" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleSectionInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: true, outcomeUnknown: true, error: "moodle_section_result_missing" };
      } catch {
        return { ok: false, sent: true, outcomeUnknown: true, error: "moodle_section_execution_interrupted" };
      }
    }
    if (MOODLE_CALENDAR_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) return { ok: false, sent: false, error: "moodle_calendar_attachment_refused" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleCalendarInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_calendar_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_calendar_execution_interrupted" };
      }
    }
    if (MOODLE_SUBSECTION_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) return { ok: false, sent: false, error: "moodle_subsection_arguments_invalid" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleSubsectionInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_subsection_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_subsection_execution_interrupted" };
      }
    }
    if (MOODLE_WORKSHOP_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) return { ok: false, sent: false, error: "moodle_workshop_attachment_refused" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleWorkshopInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_workshop_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_workshop_execution_interrupted" };
      }
    }
    if (MOODLE_LESSON_PAGE_WRITE_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) return { ok: false, sent: false, error: "moodle_lesson_page_write_arguments_invalid" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleLessonPageWriteInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: true, outcomeUnknown: true, error: "moodle_lesson_page_write_result_missing" };
      } catch {
        return { ok: false, sent: true, outcomeUnknown: true, error: "moodle_lesson_page_write_execution_interrupted" };
      }
    }
    if (MOODLE_QBANK_QUESTION_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) return { ok: false, sent: false, error: "moodle_qbank_question_arguments_invalid" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleQbankQuestionInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_qbank_question_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_qbank_question_execution_interrupted" };
      }
    }
    if (MOODLE_COURSE_SETTINGS_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) return { ok: false, sent: false, error: "moodle_course_settings_arguments_invalid" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleCourseSettingsInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_course_settings_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_course_settings_execution_interrupted" };
      }
    }
    if (MOODLE_BACKUP_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) return { ok: false, sent: false, error: "moodle_backup_arguments_invalid" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleBackupInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_backup_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_backup_execution_interrupted" };
      }
    }
    if (MOODLE_COMPLETION_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) return { ok: false, sent: false, error: "moodle_completion_arguments_invalid" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleCompletionInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_completion_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_completion_execution_interrupted" };
      }
    }
    if (MOODLE_RESTRICTIONS_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined || privateConversation !== undefined) return { ok: false, sent: false, error: "moodle_restrictions_arguments_invalid" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleRestrictionsInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_restrictions_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_restrictions_execution_interrupted" };
      }
    }
    if (MOODLE_GRADEBOOK_OPERATION_KEYS.has(operation.key)) {
      if (privateAttachment !== undefined) return { ok: false, sent: false, error: "moodle_gradebook_attachment_refused" };
      try {
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleGradebookInPage,
          args: [JSON.stringify({ mode: "execute", operation, arguments: args, binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt })],
        });
        return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_gradebook_result_missing" };
      } catch {
        return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_gradebook_execution_interrupted" };
      }
    }
    if (operation.toolName === "moodle_get_course_participant_roster") {
      if (operation.key !== "moodle.native.participants_table.privacy_roster.v1" || !operation.readOnly
        || privateAttachment !== undefined || Object.keys(args).some((field) => field !== "course_id")
        || String(args.course_id) !== binding.courseId) {
        return { ok: false, sent: false, error: "moodle_roster_arguments_invalid" };
      }
      try {
        const api = await catalog();
        const [execution] = await chrome.scripting.executeScript({
          target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: collectMoodleCourseParticipantRoster,
          args: [JSON.stringify({
            courseId: String(args.course_id),
            binding: {
              sourceBindingId: binding.sourceBindingId, courseId: binding.courseId,
              origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId,
              principalFingerprint: binding.principalFingerprint, sessionGeneration: binding.sessionGeneration,
              catalogDigest: api.catalogDigest,
            },
            expiresAt: Math.min(expiresAt || Date.now() + 59_000, Date.now() + 59_000),
          })],
        });
        const roster = execution?.result;
        if (!roster || roster.schema !== "morrow.moodle-course-roster.v1" || typeof roster.complete !== "boolean"
          || !Array.isArray(roster.identities) || roster.sourceBindingId !== binding.sourceBindingId
          || roster.courseId !== binding.courseId || roster.origin !== binding.origin || roster.siteUrl !== binding.siteUrl
          || roster.principalFingerprint !== binding.principalFingerprint || roster.sessionGeneration !== binding.sessionGeneration
          || roster.catalogDigest !== api.catalogDigest) {
          return { ok: false, sent: false, error: "moodle_roster_result_invalid" };
        }
        return { schema: "morrow.moodle-browser-result.v1", ok: true, sent: true, status: 200,
          data: roster, truncated: !roster.complete, snapshot_digest: await sha256(JSON.stringify(roster)) };
      } catch {
        return { ok: false, sent: false, error: "moodle_roster_execution_interrupted" };
      }
    }
    try {
      const moodlePayload = { mode: "execute", operation, arguments: args, ...(privateAttachment ? { privateAttachment } : {}), ...(privateAttachments ? { privateAttachments } : {}), binding: { origin: binding.origin, siteUrl: binding.siteUrl, principalId: binding.principalId, courseId: binding.courseId }, expiresAt };
      if (PRIVATE_MOODLE_STAGED_FILE_OPERATIONS.some((entry) => entry.toolName === operation?.toolName && entry.key === operation?.key) && (privateAttachment || privateAttachments)) {
        return await finishMoodleDrafts(executeMoodleInPage, moodlePayload, { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_result_missing" });
      }
      const [execution] = await chrome.scripting.executeScript({
        target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeMoodleInPage,
        // Chrome drops null object fields from scripting arguments unless they are serialized.
        args: [JSON.stringify(moodlePayload)],
      });
      return execution?.result || { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_result_missing" };
    } catch {
      return { ok: false, sent: !operation.readOnly, outcomeUnknown: !operation.readOnly, error: "moodle_execution_interrupted" };
    }
  }
  if (privateCanvasCourseFileOperation(operation)) {
    if (!privateAttachment) return { ok: false, sent: false, error: "canvas_private_attachment_required" };
    return await executeCanvasCourseFileTransfer(binding, args, expiresAt, privateAttachment);
  }
  if (privateCanvasNewQuizHotSpotOperation(operation)) {
    if (!privateAttachment) return { ok: false, sent: false, error: "canvas_private_attachment_required" };
    return await executeCanvasNewQuizHotSpotCreate(binding, args, expiresAt, privateAttachment);
  }
  if (operation.service === "course_file_content") {
    return await executeCanvasCourseFileText(binding, operation, args, expiresAt);
  }
  if (privateConversation !== undefined) {
    return await executeCanvasConversation(binding, operation, privateConversation, expiresAt);
  }
  return operation.service === "item_bank"
    ? ["list_quiz_draws", "attach_bank_to_quiz", "attach_bank_entry_to_quiz", "delete_quiz_bank_entry", "update_quiz_draw", "add_quiz_question_to_bank"].includes(operation.nickname)
      ? await executeQuizBankDraw(binding, operation, args, expiresAt)
      : await executeItemBank(binding, operation, args, expiresAt)
    : await executeCanvas(binding, operation, args, expiresAt, allowedTestStudentId);
}

function privateCanvasUploadPlan(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some((key) => !["ok", "upload_url", "upload_params"].includes(key))
    || value.ok !== true
    || typeof value.upload_url !== "string" || value.upload_url.length < 1 || value.upload_url.length > 8192
    || !value.upload_params || typeof value.upload_params !== "object" || Array.isArray(value.upload_params)) return null;
  const uploadUrl = canvasUploadUrlShape(value.upload_url);
  if (!uploadUrl) return null;
  const entries = Object.entries(value.upload_params);
  if (!entries.length || entries.length > 64 || entries.some(([key, entry]) => (
    !/^[A-Za-z0-9_.-]{1,128}$/.test(key) || key === "file" || typeof entry !== "string" || entry.length > 8192
  ))) return null;
  return { uploadUrl, entries };
}

function privateCanvasConfirmationUrl(value, canvasOrigin) {
  if (typeof value !== "string" || value.length < 1 || value.length > 8192) return null;
  let url;
  try { url = new URL(value, canvasOrigin); } catch { return null; }
  return url.protocol === "https:" && url.origin === canvasOrigin && !url.username && !url.password && !url.hash ? url : null;
}

/**
 * A Chrome match pattern carries the whole path and query, so the exact upload
 * URL is a valid filter and the observer is offered no other request. If Chrome
 * refuses that pattern, the observer falls back to the same host and path with a
 * trailing wildcard. It never widens to another host.
 */
function canvasUploadObserverPatterns(uploadUrl) {
  const prefix = `${uploadUrl.origin}${uploadUrl.pathname}*`;
  return uploadUrl.href === prefix ? [uploadUrl.href] : [uploadUrl.href, prefix];
}

function observeCanvasUploadConfirmation(uploadUrl, canvasOrigin, signal, method = "POST") {
  const expectedUrl = uploadUrl.href;
  if (canvasUploadObservers.has(expectedUrl)) return null;
  let resolve;
  let settled = false;
  let requestId = "";
  const finish = (value) => {
    if (settled) return;
    settled = true;
    signal.removeEventListener("abort", abort);
    chrome.webRequest.onBeforeRequest.removeListener(beforeRequest);
    chrome.webRequest.onHeadersReceived.removeListener(listener);
    if (canvasUploadObservers.get(expectedUrl) === observer) canvasUploadObservers.delete(expectedUrl);
    resolve(value);
  };
  const beforeRequest = (details) => {
    if (details.url !== expectedUrl || details.method !== method) return;
    if (requestId && requestId !== details.requestId) {
      finish({ error: "canvas_file_upload_request_ambiguous" });
      return;
    }
    requestId = details.requestId;
  };
  const listener = (details) => {
    if (details.url !== expectedUrl || details.method !== method || !requestId || details.requestId !== requestId) return;
    const location = (details.responseHeaders || []).find((header) => String(header.name).toLowerCase() === "location")?.value;
    finish({
      status: Number.isInteger(details.statusCode) ? details.statusCode : undefined,
      confirmation: privateCanvasConfirmationUrl(location, canvasOrigin),
    });
  };
  const abort = () => finish({ error: "canvas_file_transfer_timeout" });
  const result = new Promise((done) => { resolve = done; });
  const observer = { result, close: () => finish({ error: "canvas_file_upload_observer_closed" }) };
  const registered = canvasUploadObserverPatterns(uploadUrl).some((pattern) => {
    try {
      chrome.webRequest.onBeforeRequest.addListener(beforeRequest, { urls: [pattern] });
      chrome.webRequest.onHeadersReceived.addListener(listener, { urls: [pattern] }, ["responseHeaders"]);
      return true;
    } catch {
      chrome.webRequest.onBeforeRequest.removeListener(beforeRequest);
      chrome.webRequest.onHeadersReceived.removeListener(listener);
      return false;
    }
  });
  if (!registered) return null;
  signal.addEventListener("abort", abort, { once: true });
  canvasUploadObservers.set(expectedUrl, observer);
  return observer;
}

function canvasUploadRedirectKept(response, uploadUrl, canvasOrigin) {
  if (!response || response.redirected !== true) return true;
  let finalUrl;
  try { finalUrl = new URL(response.url); } catch { return false; }
  if (finalUrl.protocol !== "https:" || finalUrl.username || finalUrl.password || finalUrl.hash) return false;
  return finalUrl.origin === uploadUrl.origin || finalUrl.origin === canvasOrigin;
}

function canvasUploadLocationKept(response, uploadUrl, canvasOrigin) {
  const location = response?.headers?.get?.("location");
  if (typeof location !== "string" || !location) return true;
  let next;
  try { next = new URL(location, uploadUrl); } catch { return false; }
  if (next.protocol !== "https:" || next.username || next.password || next.hash) return false;
  return next.origin === uploadUrl.origin || next.origin === canvasOrigin;
}

/**
 * A Hot Spot PUT may stay on the host the isolated media init named. A redirect
 * to any other host, including the Canvas origin, is refused.
 */
function canvasHotSpotRedirectKept(response, uploadUrl) {
  if (!response || response.redirected !== true) return true;
  let finalUrl;
  try { finalUrl = new URL(response.url); } catch { return false; }
  if (finalUrl.protocol !== "https:" || finalUrl.username || finalUrl.password || finalUrl.hash) return false;
  return finalUrl.origin === uploadUrl.origin;
}

function canvasHotSpotLocationKept(response, uploadUrl) {
  const location = response?.headers?.get?.("location");
  if (typeof location !== "string" || !location) return true;
  let next;
  try { next = new URL(location, uploadUrl); } catch { return false; }
  if (next.protocol !== "https:" || next.username || next.password || next.hash) return false;
  return next.origin === uploadUrl.origin;
}

/**
 * One reviewed New Quizzes Hot Spot question, sent once.
 *
 * Canvas splits this into three requests that only work in order. The page reads
 * the current course, quiz and complete saved question list. The isolated world
 * asks the bound Canvas or quiz host for one media upload URL. This worker sends
 * the reviewed bytes to the https host that answer named, including inst-fs and
 * S3, and watches that exact request so it learns the real response even when
 * the upload host answers opaquely. Only a confirmed upload lets the page create
 * the question, with the same URL minus its query string, and reread what Canvas
 * saved. A watch that ends without confirming refuses the create even when the
 * worker's own read of the PUT looked like a success, and because the bytes may
 * have reached the host anyway, that success-looking read leaves the outcome
 * unknown.
 *
 * Nothing here is sent twice. Once the create is dispatched, an ending that does
 * not prove a refusal is reported as an unknown outcome, and Morrow never
 * repeats an unknown outcome.
 */
/**
 * What a person reads when a reviewed Hot Spot does not complete.
 *
 * A state Morrow can explain keeps its own words, because those words name the
 * one step that person takes next. Course file access is the state that matters
 * here: it is a Chrome permission, so the Gateway cannot see it while it is
 * preparing the question and only this worker learns it is off. Everything else
 * names the step that did not complete.
 */
function hotSpotFailureMessage(error) {
  return problemCopy(error).known ? problemText(error) : "Canvas could not complete the reviewed Hot Spot question.";
}

async function executeCanvasNewQuizHotSpotCreate(binding, args, expiresAt, privateAttachment) {
  const deadline = boundedCommandDeadline(expiresAt, COURSE_FILE_READ_TIMEOUT_MS);
  if (!deadline) return { ok: false, sent: false, error: "canvas_hot_spot_transfer_timeout" };
  if (!await courseFileStorageAccessEnabled()) return { ok: false, sent: false, error: "canvas_file_storage_access_required" };
  if (!commandDeadlineCurrent(deadline)) return { ok: false, sent: false, error: "canvas_hot_spot_transfer_timeout" };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
  let uploadDispatched = false;
  let uploadStatus;
  let uploadObserver;
  let uploadHost;
  try {
    const execute = async (input) => {
      if (!commandDeadlineCurrent(deadline)) throw new Error("canvas_hot_spot_transfer_timeout");
      const [execution] = await chrome.scripting.executeScript({
        target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeCanvasNewQuizHotSpotInPage,
        args: [JSON.stringify(input)],
      });
      return execution?.result || null;
    };
    const base = {
      binding: { origin: binding.origin, courseId: binding.courseId, principalId: binding.principalId },
      assignmentId: String(args.assignment_id),
      beforeItemsSha256: args.before_items_sha256,
    };
    const prepared = await execute({ ...base, mode: "initialize" });
    if (prepared?.ok !== true || prepared?.sent !== false || !prepared.data
      || String(prepared.data.course_id) !== binding.courseId
      || String(prepared.data.assignment_id) !== String(args.assignment_id)
      || !Number.isSafeInteger(prepared.data.item_count) || prepared.data.item_count < 0) {
      return { ok: false, sent: false, error: prepared?.error || "canvas_hot_spot_upload_init_invalid" };
    }
    // The page's fetch is not asked for the media URL. A replaced window.fetch
    // cannot name the host that receives the image.
    const [initialized] = await chrome.scripting.executeScript({
      target: { tabId: binding.tabId, frameIds: [0] }, world: "ISOLATED", func: executeCanvasHotSpotMediaInitIsolated,
      args: [JSON.stringify({
        origin: binding.origin,
        courseId: binding.courseId,
        assignmentId: String(args.assignment_id),
        expiresAt: deadline,
      })],
    });
    const supplied = initialized?.result?.upload_url;
    const uploadUrl = initialized?.result?.ok === true ? canvasUploadUrlShape(supplied) : null;
    if (!uploadUrl || uploadUrl.href !== canvasUploadUrlShape(supplied)?.href) {
      return {
        ok: false, sent: false,
        error: typeof supplied === "string" && !canvasUploadUrlShape(supplied)
          ? "canvas_hot_spot_upload_url_refused"
          : (initialized?.result?.error || "canvas_hot_spot_upload_init_invalid"),
      };
    }
    uploadHost = uploadUrl.hostname;
    uploadObserver = observeCanvasUploadConfirmation(uploadUrl, binding.origin, controller.signal, "PUT");
    if (!uploadObserver) return { ok: false, sent: false, error: "canvas_hot_spot_upload_observer_unavailable" };
    const bytes = Uint8Array.from(atob(privateAttachment.bytes_base64), (character) => character.charCodeAt(0));
    if (bytes.byteLength !== privateAttachment.manifest.size_bytes
      || await sha256Bytes(bytes) !== privateAttachment.manifest.sha256) {
      return { ok: false, sent: false, error: "canvas_private_attachment_invalid" };
    }
    if (!commandDeadlineCurrent(deadline)) throw new Error("canvas_hot_spot_transfer_timeout");
    uploadDispatched = true;
    const upload = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": privateAttachment.content_type },
      credentials: "omit",
      cache: "no-store",
      redirect: "manual",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
      body: bytes,
    });
    if (!canvasHotSpotRedirectKept(upload, uploadUrl) || !canvasHotSpotLocationKept(upload, uploadUrl)) {
      return {
        ok: false, sent: true, outcomeUnknown: true, status: upload.status,
        upload_host: uploadHost, error: "canvas_hot_spot_upload_url_refused",
      };
    }
    const observed = await uploadObserver.result;
    uploadStatus = Number.isInteger(observed.status) ? observed.status : upload.status;
    // An observer error is the confirmation channel reporting that it confirmed
    // nothing. It disqualifies the upload even when this worker's own fetch read
    // a 2xx.
    if (observed.error || !(Number.isInteger(uploadStatus) && uploadStatus >= 200 && uploadStatus < 300)) {
      // No question exists yet, so this ending is about the image alone. It is
      // still never repeated on its own: Morrow reports it and stops.
      return {
        ok: false, sent: true, outcomeUnknown: canvasWriteOutcomeUncertain(uploadStatus),
        ...(Number.isInteger(uploadStatus) ? { status: uploadStatus } : {}),
        upload_host: uploadHost,
        error: observed.error || "canvas_hot_spot_upload_refused",
      };
    }
    const created = await execute({
      ...base,
      mode: "complete",
      upload_url: uploadUrl.href,
      item: args.item,
      payloadSha256: args.payload_sha256,
      expiresAt: deadline,
    });
    if (!created) return { ok: false, sent: true, outcomeUnknown: true, error: "canvas_hot_spot_create_interrupted" };
    if (created.ok !== true) {
      return {
        ok: false,
        // The page reports a refusal it made before the create as not sent. The
        // question does not exist, so a fresh review may plan it again.
        sent: created.sent === true,
        outcomeUnknown: created.sent === true && created.outcomeUnknown !== false,
        ...(Number.isInteger(created.status) ? { status: created.status } : {}),
        ...(created.verification ? { verification: created.verification } : {}),
        error: created.error || "canvas_hot_spot_create_invalid",
      };
    }
    const itemId = decimalId(created?.data?.item_id);
    const expectedImageUrl = unsignedHotSpotImageUrl(uploadUrl.href);
    const expectedTargets = [
      { type: "canvas_course", id: binding.courseId },
      { type: "canvas_new_quiz", id: String(args.assignment_id) },
      { type: "canvas_new_quiz_item", id: itemId },
    ];
    if (created.schema !== "morrow.canvas-new-quiz-hot-spot.v1"
      || created.sent !== true || created.outcomeUnknown !== false
      || !created.verification || Object.keys(created.verification).length !== 5
      || created.verification.schema !== "morrow.browser-verification.v1"
      || created.verification.status !== "verified"
      || created.verification.strategy !== "new-quiz-item-lifecycle"
      || created.verification.evidence !== "complete_created_item_shape_and_item_list_reread"
      || !Array.isArray(created.verification.targets)
      || stableJson(created.verification.targets) !== stableJson(expectedTargets)
      || !created.data
      || String(created.data.course_id) !== binding.courseId
      || String(created.data.assignment_id) !== String(args.assignment_id)
      || !itemId
      || created.data.interaction_type_slug !== "hot-spot"
      || created.data.image_url !== expectedImageUrl
      || created.data.payload_sha256 !== args.payload_sha256
      || created.data.item_count !== prepared.data.item_count + 1) {
      return { ok: false, sent: true, outcomeUnknown: true, status: created.status, error: "canvas_hot_spot_create_unverified" };
    }
    return {
      schema: "morrow.canvas-new-quiz-hot-spot.v1",
      ok: true,
      sent: true,
      outcomeUnknown: false,
      ...(Number.isInteger(created.status) ? { status: created.status } : {}),
      verification: created.verification,
      data: {
        course_id: binding.courseId,
        assignment_id: String(args.assignment_id),
        item_id: String(created.data.item_id),
        item_count: created.data.item_count,
        interaction_type_slug: "hot-spot",
        image_url: created.data.image_url,
        payload_sha256: created.data.payload_sha256,
        sha256: privateAttachment.manifest.sha256,
        upload_host: uploadHost,
      },
    };
  } catch (error) {
    return {
      ok: false,
      sent: uploadDispatched,
      outcomeUnknown: uploadDispatched,
      ...(Number.isInteger(uploadStatus) ? { status: uploadStatus } : {}),
      ...(uploadDispatched ? { upload_host: uploadHost } : {}),
      error: controller.signal.aborted ? "canvas_hot_spot_transfer_timeout" : "canvas_hot_spot_transfer_interrupted",
    };
  } finally {
    uploadObserver?.close();
    clearTimeout(timeout);
  }
}

/**
 * The one Canvas upload this reviewed transfer sends, resolved from the catalog's own upload route
 * and the ids that name its target. A course upload must name the selected course. A folder,
 * group, or section upload is proved against the selected course in the page immediately before
 * anything is sent. A person's files and an account rubric import are site requests, never course
 * requests: only the signed-in person's own files are reachable, and both need Account access.
 */
function canvasReviewedUploadTarget(binding, args) {
  const operation = state.operations.get(String(args?.upload_tool || ""));
  const kind = operation?.provider === "canvas" ? canvasReviewedUploadKind(operation) : undefined;
  const path = kind ? canvasReviewedUploadPath(operation, args.upload_arguments) : "";
  if (!path || decimalId(args?.course_id) !== binding.courseId) return null;
  const namedCourse = args.upload_arguments?.course_id;
  if (namedCourse !== undefined && decimalId(namedCourse) !== binding.courseId) return null;
  if (path.startsWith("/v1/users/")) {
    const namedUser = args.upload_arguments?.user_id;
    if (namedUser !== "self" && decimalId(namedUser) !== binding.principalId) return null;
  }
  const siteTarget = path.startsWith("/v1/users/") || path.startsWith("/v1/accounts/");
  return { kind, uploadPath: `/api${path}`, ...(siteTarget ? { siteTarget: true } : {}) };
}

async function executeCanvasCourseFileTransfer(binding, args, expiresAt, privateAttachment) {
  const target = canvasReviewedUploadTarget(binding, args);
  if (!target) return { ok: false, sent: false, error: "canvas_file_upload_target_invalid" };
  // A person's files and an account rubric import apply beyond the selected course, so they need
  // the same Account access a site operation needs. Nothing has been sent when this refuses.
  if (target.siteTarget && (await storage()).courseAccessMode !== "account") {
    return { ok: false, sent: false, error: "course_access_account_required" };
  }
  const deadline = boundedCommandDeadline(expiresAt, target.kind === "rubric_csv" ? COURSE_FILE_READ_TIMEOUT_MS * 4 : COURSE_FILE_READ_TIMEOUT_MS);
  if (!deadline) return { ok: false, sent: false, error: "canvas_file_transfer_timeout" };
  if (!await courseFileStorageAccessEnabled()) return { ok: false, sent: false, error: "canvas_file_storage_access_required" };
  if (!commandDeadlineCurrent(deadline)) return { ok: false, sent: false, error: "canvas_file_transfer_timeout" };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1, deadline - Date.now()));
  let uploadDispatched = false;
  let uploadStatus;
  let uploadObserver;
  try {
    const execute = async (input) => {
      if (!commandDeadlineCurrent(deadline)) throw new Error("canvas_file_transfer_timeout");
      const [execution] = await chrome.scripting.executeScript({
        target: { tabId: binding.tabId, frameIds: [0] }, world: "MAIN", func: executeCanvasCourseFileTransferInPage,
        args: [JSON.stringify(input)],
      });
      return execution?.result || null;
    };
    const transferInput = {
      binding: { origin: binding.origin, courseId: binding.courseId, principalId: binding.principalId },
      target,
      attachment: privateAttachment,
      expiresAt: deadline,
    };
    // A folder, group, or section names no course, so the page reads the object and proves the
    // bound course owns it before anything is sent. A course upload already proved its course
    // above, and a site upload already cleared the Account access gate.
    if (target.kind === "file" && /^\/api\/v1\/(?:folders|groups|sections)\//.test(target.uploadPath)) {
      const resolved = await execute({ ...transferInput, mode: "resolve" });
      if (!resolved?.ok || resolved?.sent !== false || resolved?.data?.upload_path !== target.uploadPath) {
        return { ok: false, sent: false, error: resolved?.error || "canvas_file_upload_target_invalid" };
      }
    }
    const folderId = canvasUploadFolderId(target.uploadPath);
    if (target.kind === "rubric_csv") {
      // The import goes to Canvas itself with the signed-in session, so the page sends it and waits
      // for Canvas to finish the import.
      uploadDispatched = true;
      const imported = await execute({ ...transferInput, mode: "rubric" });
      return imported || { ok: false, sent: true, outcomeUnknown: true, error: "canvas_rubric_import_result_missing" };
    }
    const prepared = await execute({ ...transferInput, mode: "preflight" });
    if (prepared?.ok !== true || prepared?.sent !== false || String(prepared.data?.course_id) !== binding.courseId
      || prepared.data?.upload_path !== target.uploadPath) {
      return { ok: false, sent: false, error: prepared?.error || "canvas_file_upload_init_invalid" };
    }
    // The page's fetch is not asked for the upload URL. A replaced window.fetch
    // cannot name the host that receives the file.
    const [initialized] = await chrome.scripting.executeScript({
      target: { tabId: binding.tabId, frameIds: [0] }, world: "ISOLATED", func: executeCanvasUploadInitIsolated,
      args: [JSON.stringify({
        origin: binding.origin,
        uploadPath: target.uploadPath,
        filename: privateAttachment.manifest.filename,
        size: privateAttachment.manifest.size_bytes,
        contentType: privateAttachment.content_type,
        expiresAt: deadline,
      })],
    });
    const plan = privateCanvasUploadPlan(initialized?.result);
    if (!plan) {
      const supplied = initialized?.result?.upload_url;
      return {
        ok: false, sent: false,
        error: typeof supplied === "string" && !canvasUploadUrlShape(supplied) ? "canvas_file_upload_url_refused" : (initialized?.result?.error || "canvas_file_upload_init_invalid"),
      };
    }
    const form = new FormData();
    for (const [key, value] of plan.entries) form.append(key, value);
    form.append("file", new Blob([Uint8Array.from(atob(privateAttachment.bytes_base64), (character) => character.charCodeAt(0))], {
      type: privateAttachment.content_type,
    }), privateAttachment.manifest.filename);
    if (plan.uploadUrl.href !== canvasUploadUrlShape(initialized.result.upload_url)?.href) {
      return { ok: false, sent: false, error: "canvas_file_upload_url_refused" };
    }
    uploadObserver = observeCanvasUploadConfirmation(plan.uploadUrl, binding.origin, controller.signal);
    if (!uploadObserver) return { ok: false, sent: false, error: "canvas_file_upload_observer_unavailable" };
    if (!commandDeadlineCurrent(deadline)) throw new Error("canvas_file_transfer_timeout");
    uploadDispatched = true;
    const upload = await fetch(plan.uploadUrl, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      redirect: "manual",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
      body: form,
    });
    if (!canvasUploadRedirectKept(upload, plan.uploadUrl, binding.origin) || !canvasUploadLocationKept(upload, plan.uploadUrl, binding.origin)) {
      return { ok: false, sent: true, outcomeUnknown: true, status: upload.status, error: "canvas_file_upload_url_refused" };
    }
    const observed = await uploadObserver.result;
    uploadStatus = observed.status || upload.status;
    const confirmation = observed.confirmation;
    if (!confirmation || !((uploadStatus >= 300 && uploadStatus < 400) || uploadStatus === 201)) {
      return { ok: false, sent: true, outcomeUnknown: true, status: uploadStatus, error: "canvas_file_upload_confirmation_refused" };
    }
    const completed = await execute({
      ...transferInput,
      mode: "complete",
      confirmation_url: confirmation.href,
      upload_status: uploadStatus,
    });
    if (!completed?.ok || !completed?.data || typeof completed.data.download_url !== "string") {
      return { ok: false, sent: true, outcomeUnknown: true, status: uploadStatus, error: completed?.error || "canvas_file_completion_invalid" };
    }
    const downloadUrl = privateCanvasConfirmationUrl(completed.data.download_url, binding.origin);
    if (!downloadUrl || !decimalId(completed.data.file?.id) || String(completed.data.course_id) !== binding.courseId
      || completed.data.upload_path !== target.uploadPath || completed.data.sha256 !== privateAttachment.manifest.sha256) {
      return { ok: false, sent: true, outcomeUnknown: true, status: uploadStatus, error: "canvas_file_readback_mismatch" };
    }
    if (!commandDeadlineCurrent(deadline)) throw new Error("canvas_file_transfer_timeout");
    // Canvas serves a course file to the signed-in person, so the saved bytes are
    // read back with that session. The request is made to Canvas itself, and the
    // redirect it answers with carries the file store's own signed token rather
    // than this session. Without the session Canvas answers the sign-in page with
    // HTTP 200, which is not the file and proves nothing about it.
    const download = await fetch(downloadUrl, {
      credentials: "include",
      cache: "no-store",
      redirect: "follow",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    if (!download.ok) return { ok: false, sent: true, outcomeUnknown: true, status: download.status, error: "canvas_file_download_http_" + download.status };
    let finalUrl;
    try { finalUrl = new URL(download.url); } catch { return { ok: false, sent: true, outcomeUnknown: true, status: download.status, error: "canvas_file_download_origin_refused" }; }
    if (finalUrl.protocol !== "https:") return { ok: false, sent: true, outcomeUnknown: true, status: download.status, error: "canvas_file_download_origin_refused" };
    if (finalUrl.origin === binding.origin && /^\/login(?:\/|$)/.test(finalUrl.pathname)) {
      return { ok: false, sent: true, outcomeUnknown: true, status: download.status, error: "canvas_file_download_session_required" };
    }
    const bytes = await boundedResponseBytes(download, MAX_PRIVATE_FILE_BYTES, controller.signal);
    if (bytes.byteLength !== privateAttachment.manifest.size_bytes || await sha256Bytes(bytes) !== privateAttachment.manifest.sha256) {
      return { ok: false, sent: true, outcomeUnknown: true, status: download.status, error: "canvas_file_download_digest_mismatch" };
    }
    return {
      schema: "morrow.canvas-course-file-transfer.v1", ok: true, sent: true, outcomeUnknown: false, status: uploadStatus,
      verification: { schema: "morrow.browser-verification.v1", status: "verified", targets: [
        { type: "canvas_course", id: binding.courseId },
        ...(folderId ? [{ type: "canvas_folder", id: folderId }] : []),
        { type: "canvas_file", id: String(completed.data.file.id) },
      ] },
      data: {
        course_id: binding.courseId,
        upload_tool: String(args.upload_tool),
        ...(folderId ? { folder_id: folderId } : {}),
        file: completed.data.file, sha256: privateAttachment.manifest.sha256,
      },
    };
  } catch (error) {
    return {
      ok: false,
      sent: uploadDispatched,
      outcomeUnknown: uploadDispatched,
      ...(Number.isInteger(uploadStatus) ? { status: uploadStatus } : {}),
      error: controller.signal.aborted ? "canvas_file_transfer_timeout" : "canvas_file_transfer_interrupted",
    };
  } finally {
    uploadObserver?.close();
    clearTimeout(timeout);
  }
}

function supportedCanvasContentGuardOperation(operation, guard) {
  if (!guard || typeof guard !== "object" || Array.isArray(guard)) return false;
  return CANVAS_CONTENT_GUARD_OPERATIONS.some((candidate) => candidate.kind === guard.kind
    && candidate.toolName === operation.toolName && candidate.key === operation.key);
}

/** The named reason at the front of an executor's own error, if it states one. */
function refusalToken(error) {
  const text = typeof error === "string" ? error.trim() : "";
  const token = /^([a-z][a-z0-9]*(?:_[a-z0-9]+)+)/.exec(text)?.[1];
  return token && token.length <= 100 ? token : undefined;
}

async function editScopeProblem(command, binding, operation) {
  if (command.kind !== "invoke_write") return null;
  const authorization = command.outerGrant?.authorization;
  if (!authorization || authorization.kind === "review") return null;
  if (Object.hasOwn(command.arguments || {}, "morrow_new_quiz_settings_guard")) return problem("new_quiz_settings_review_required", "New Quiz settings need review for this exact change.", true);
  if (Object.hasOwn(command.arguments || {}, "morrow_new_quiz_lifecycle_guard")) return problem("new_quiz_lifecycle_review_required", "A New Quiz create or delete needs review for this exact course and quiz state.", true);
  if (Object.hasOwn(command.arguments || {}, "morrow_new_quiz_effect_guard")) return problem("new_quiz_effect_review_required", "A New Quiz accommodation or report request needs review for this exact target and payload.", true);
  if (Object.hasOwn(command.arguments || {}, "morrow_new_quiz_item_position_guard")) return problem("new_quiz_item_position_review_required", "A New Quiz item move needs review for this exact order.", true);
  if (authorization.kind !== "edit_scope") return problem("edit_policy_authorization_invalid", "The Edit permission evidence is invalid.", false);
  const wholeBodyReason = wholeBodyEditRefusal(operation, command.arguments || {});
  if (wholeBodyReason) return problem("canvas_whole_body_edit_refused", wholeBodyReason, true);
  const api = await catalog();
  const stored = await storage();
  const permission = await editPermissionFor(binding, stored, api);
  if (!permission || authorization.policyDigest !== permission.scopeDigest || authorization.policyRevision !== permission.revision) {
    return problem("edit_policy_stale", "The selected Edit permission changed. Create a fresh plan or review this change.", true);
  }
  const canvasContentGuard = command.arguments?.morrow_canvas_content_guard;
  const pageGuard = command.arguments?.morrow_page_guard;
  const itemBankGuard = command.arguments?.morrow_item_bank_guard;
  if ([canvasContentGuard, pageGuard, itemBankGuard].filter(Boolean).length > 1) return problem("edit_policy_guard_ambiguous", "This change has conflicting Canvas content guards.", false);
  const canvasContentGuardKind = canvasContentGuard && typeof canvasContentGuard === "object" && !Array.isArray(canvasContentGuard) ? canvasContentGuard.kind : undefined;
  const pageGuardKind = pageGuard && typeof pageGuard === "object" && !Array.isArray(pageGuard) ? pageGuard.kind : undefined;
  const itemBankGuardKind = itemBankGuard && typeof itemBankGuard === "object" && !Array.isArray(itemBankGuard) ? itemBankGuard.kind : undefined;
  const rules = permission.rules.filter((entry) => entry.operationKey === operation.key && entry.toolName === operation.toolName
    && (canvasContentGuard
      ? (entry.canvasContentGuardKind || undefined) === canvasContentGuardKind
      : pageGuard
        ? (entry.pageGuardKind || undefined) === pageGuardKind
        : itemBankGuard
          ? (entry.itemBankGuardKind || undefined) === itemBankGuardKind
          : !entry.canvasContentGuardKind && !entry.pageGuardKind && !entry.itemBankGuardKind));
  if (rules.length !== 1) return problem("edit_policy_rule_refused", "This change is outside the selected Edit permission.", true);
  const rule = rules[0];
  if (rule.requiresCanvasContentGuard && (!canvasContentGuard || typeof canvasContentGuard !== "object" || Array.isArray(canvasContentGuard))) {
    return problem("edit_policy_canvas_content_guard_required", "This Canvas content repair needs its current content guard.", true);
  }
  if (rule.requiresCanvasContentGuard && !supportedCanvasContentGuardOperation(operation, canvasContentGuard)) {
    return problem("edit_policy_canvas_content_guard_refused", "This Canvas content repair does not match its exact guarded operation.", false);
  }
  if (rule.requiresPageGuard && (!pageGuard || typeof pageGuard !== "object" || Array.isArray(pageGuard))) {
    return problem("edit_policy_page_guard_required", "This Canvas Page change needs its current Page guard.", true);
  }
  if (rule.requiresItemBankGuard && !guardedItemBankUpdate(operation, command.arguments)) {
    return problem("edit_policy_item_bank_guard_required", "This Item Bank question repair needs its current question and its confirmed list of affected courses.", true);
  }
  const fields = changedFields(command.arguments);
  if (rule.allowedChangedFields.length > 0 && !fields.length) {
    return problem("edit_policy_fields_refused", "This change does not include a field selected for Edit access.", true);
  }
  if (fields.some((field) => !rule.allowedChangedFields.includes(field))) {
    return problem("edit_policy_fields_refused", "This change includes fields outside the selected Edit permission.", true);
  }
  return null;
}

// Canvas's two "Update/create page" routes create the page when it does not exist: a page route
// whose url_or_id names no page creates that page, and the front page route creates a published
// page and sets it as the front page when the course has none. Edit access changes only what
// exists, so an Edit change on either route is sent only after a read of its page, immediately
// before the change, finds it. A guarded content repair reads its page in Canvas itself.
const CANVAS_PAGE_UPSERT_READS = Object.freeze({
  "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses": Object.freeze({
    toolName: "canvas_show_page_courses",
    key: "GET /v1/courses/{course_id}/pages/{url_or_id}#show_page_courses",
    argumentNames: Object.freeze(["course_id", "url_or_id"]),
  }),
  "PUT /v1/courses/{course_id}/front_page#update_create_front_page_courses": Object.freeze({
    toolName: "canvas_show_front_page_courses",
    key: "GET /v1/courses/{course_id}/front_page#show_front_page_courses",
    argumentNames: Object.freeze(["course_id"]),
  }),
});

async function editScopePageMissingProblem(command, binding, operation) {
  const read = operation.provider === "canvas" ? CANVAS_PAGE_UPSERT_READS[operation.key] : undefined;
  const args = command.arguments || {};
  if (!read || command.kind !== "invoke_write" || command.outerGrant?.authorization?.kind !== "edit_scope"
    || args.morrow_canvas_content_guard || args.morrow_page_guard) return null;
  const missing = problem("edit_policy_page_missing", "Morrow sent nothing: Edit access changes only a page that already exists, and Canvas does not hold this page, so the change would create it. Check the page address, or add a new page with the page create action.", true);
  const readOperation = state.operations.get(read.toolName);
  if (!readOperation || readOperation.key !== read.key || readOperation.readOnly !== true
    || read.argumentNames.some((name) => typeof args[name] !== "string" || !args[name])) return missing;
  try {
    const page = await executeOperation(binding, internalCanvasCourseRead(binding, readOperation),
      Object.fromEntries(read.argumentNames.map((name) => [name, args[name]])), command.expiresAt);
    return page?.ok === true && page.data && typeof page.data === "object" && decimalId(page.data.page_id) ? null : missing;
  } catch {
    return missing;
  }
}

/**
 * True for an operation that carries a Canvas API route. The Canvas browser
 * catalog holds Morrow's own in-page routes instead, and the admission model
 * reads a route path, so it does not describe them. Each of those routes names
 * its course in its own `course_id` argument.
 */
function canvasApiRouteOperation(operation) {
  return operation?.provider === "canvas" && typeof operation.path === "string" && operation.path.length > 0;
}

function operationCourseId(operation, args) {
  if (operation?.provider === "moodle") return decimalId(args?.course_id);
  if (!operation || operation.provider !== "canvas") return "";
  if (!canvasApiRouteOperation(operation)) return decimalId(args?.course_id);
  const target = canvasOperationAdmission(operation).courseTarget;
  const field = target.kind === "none" ? "" : target.argument || "";
  return field ? decimalId(args?.[field]) : "";
}

function courseScopeProblem(command, binding, operation, canvasConversation) {
  if (canvasConversation) return null;
  const target = operationCourseId(operation, command.arguments || {});
  if (operation.provider === "moodle") {
    if (operation.toolName === "moodle_list_my_courses") return null;
    if (!target || target !== binding.courseId) return problem("course_binding_mismatch", "This request does not match the selected course.", true);
    return null;
  }
  // One of Morrow's own in-page Canvas routes. It carries no Canvas API path, so
  // its selected course is the `course_id` it was called with and nothing else.
  if (!canvasApiRouteOperation(operation)) {
    return target && target === binding.courseId
      ? null
      : problem("course_binding_mismatch", "This request does not match the selected course.", true);
  }
  const admission = canvasOperationAdmission(operation);
  // A site request acts on the connected Canvas site as the signed-in person, so the selected course
  // does not narrow it. The binding already proved that site, that person and that session.
  if (admission.authority === "site") {
    return command.kind === "invoke_write" && admission.write.state === "held"
      ? problem("course_scope_required", "This change needs an LTI tool's own authorization or Morrow's reviewed file transfer.", true)
      : null;
  }
  // The Item Bank routes name a bank, never a course, so the guarded repair proves the course
  // through the guard instead of through a path argument. The frame checks the same course again
  // before it sends anything.
  const itemBankGuard = command.kind === "invoke_write" ? guardedItemBankUpdate(operation, command.arguments) : null;
  if (itemBankGuard) {
    return itemBankGuard.course_id === binding.courseId
      ? null
      : problem("course_binding_mismatch", "This request does not match the selected course.", true);
  }
  if (command.kind === "invoke_write" && admission.write.state === "held") {
    return problem("course_scope_required", "This change needs an LTI tool's own authorization or Morrow's reviewed file transfer.", true);
  }
  if (target && target !== binding.courseId) return problem("course_binding_mismatch", "This request does not match the selected course.", true);
  // The route names one object, not a course. Only the object id can be checked here; the course
  // that owns the object is read in the bound tab immediately before the change is sent. A route
  // that creates the object names no object at all, so what is checked here is the input that says
  // which calendar the new one lands in.
  if (admission.courseTarget.kind === "semantic_course_object" && command.kind === "invoke_write") {
    const semanticTarget = admission.courseTarget.target;
    if (semanticTarget.createsObject) {
      const context = canvasSemanticContextInputState(semanticTarget, command.arguments || {}, binding.courseId);
      if (context === "selected_course") return null;
      return context === "multi_context"
        ? problem(CANVAS_MULTI_CONTEXT_REFUSAL, `Morrow changes one course, and this ${semanticTarget.object} names more than one.`, true)
        : problem("canvas_semantic_target_course_mismatch", "This change needs the selected course's own calendar.", true);
    }
    return decimalId(command.arguments?.[semanticTarget.objectParameter])
      ? null
      : problem("canvas_semantic_target_course_mismatch", `This change needs one exact Canvas ${semanticTarget.object}.`, true);
  }
  if (!target && command.kind === "invoke_write") return problem("course_scope_required", "This change needs one selected course target.", true);
  return null;
}

/**
 * The selected course is known, but its signed-in site tab is not the one this connection was made
 * from: it was closed, signed out, or moved. Nothing has been sent. The message names that exact
 * site and the one control that reconnects it, which is the state the Morrow Bridge popup and the
 * setup guide already show for the same course.
 */
function lostCourseSiteProblem(binding, operation) {
  const site = binding?.siteUrl || binding?.origin || "";
  if (!binding || binding.provider !== operation.provider || !site) {
    return problem("canvas_binding_required", "Select one current connection for this learning platform.", true);
  }
  const platform = binding.provider === "moodle" ? "Moodle" : "Canvas";
  const course = String(binding.courseName || "").trim().slice(0, 200);
  return problem("canvas_binding_required", [
    `Morrow sent nothing: the ${platform} site tab for ${course || "this selected course"} is not open and signed in.`,
    `Select Open ${platform} in the Morrow Bridge popup, or open ${site} in Chrome yourself, and sign in if asked.`,
  ].join(" ").slice(0, 900), true);
}

function testStudentCacheKey(binding) {
  return `${binding.sourceBindingId}:${binding.courseId}`;
}

function validTestStudentId(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value);
  return /^[1-9][0-9]{0,18}$/.test(text) ? text : null;
}

function recordTestStudentId(binding, data) {
  const id = validTestStudentId(data?.id);
  if (id) courseTestStudentIds.set(testStudentCacheKey(binding), id);
  return id;
}

/**
 * The verified test student for one connected course. Canvas returns it from its
 * own read route, and Canvas creates the course's test student on the first such
 * call. Morrow keeps only the decimal id; nothing about the person is stored.
 */
async function verifiedTestStudentId(binding, expiresAt) {
  const key = testStudentCacheKey(binding);
  const known = courseTestStudentIds.get(key);
  if (known) return known;
  const operation = state.operations.get("canvas_return_test_student_for_course");
  if (!operation?.readOnly) return null;
  try {
    const result = await executeOperation(
      binding,
      internalCanvasCourseRead(binding, operation),
      { course_id: String(binding.courseId) },
      expiresAt,
    );
    if (result?.ok !== true) return null;
    return recordTestStudentId(binding, result.data);
  } catch {
    return null;
  }
}

async function commandContext(command, { lease = null } = {}) {
  if (command.generation !== state.generation || Date.now() > command.expiresAt) {
    return { failure: problem("stale_bridge_command", "The bridge command is stale.", false) };
  }
  const operation = state.operations.get(command.toolName) || privateCanvasCourseFileCommand(command)
    || privateCanvasNewQuizHotSpotCommand(command) || privateMoodleEnrolmentCandidateCommand(command);
  if (!operation || operation.key !== command.operationKey || operation.readOnly !== (command.kind === "invoke_read")) {
    return { failure: problem("operation_catalog_mismatch", "The command does not match the connector catalog.", false) };
  }
  // A change always probes the course site again here, so the reading immediately before a write is
  // never one kept for an earlier request. WI-1.2: when that probe finds no signed-in site tab,
  // bindingForCommand opens the site once (D1a) and reads the binding again before this fails.
  const binding = await bindingForCommand(command, operation, { lease });
  if (!binding?.runtimeVerified || binding.provider !== operation.provider) return { failure: lostCourseSiteProblem(binding, operation) };
  const versionFailure = await moodleVersionProblem(binding, operation);
  if (versionFailure) return { failure: versionFailure };
  const accountOperation = operation.provider === "canvas" && canvasApiRouteOperation(operation)
    ? canvasOperationAdmission(operation).authority === "site"
    : operation.provider === "moodle" && operation.toolName === "moodle_list_my_courses";
  if (accountOperation && (await storage()).courseAccessMode !== "account") {
    return { failure: problem("course_access_account_required", "Morrow sent nothing. This action applies to the learning account and cannot be limited to selected courses. Choose Account access in the Morrow Bridge popup to use it.", true) };
  }
  const privateConversationPresent = Object.hasOwn(command, "privateConversation");
  const privateConversation = privateConversationPresent
    ? normalizeCanvasConversationPrivatePayload(command.privateConversation)
    : undefined;
  const canvasConversation = command.kind === "invoke_write"
    && command.privateAttachment === undefined
    && command.privateAttachments === undefined
    && privateConversation !== undefined
    && canvasConversationOperationMatches(operation, privateConversation);
  const courseFailure = courseScopeProblem(command, binding, operation, canvasConversation);
  if (courseFailure) return { failure: courseFailure };
  // Defense in depth for the two internal read controls. Only Morrow's own
  // modules set them, only on one Canvas Page read, and the test student id
  // must be the one Canvas itself returned for this connected course.
  const liveAxe = command.arguments?.morrow_live_axe;
  if (liveAxe !== undefined && (liveAxe !== true || command.kind !== "invoke_read"
    || operation.provider !== "canvas" || operation.toolName !== "canvas_show_page_courses")) {
    return { failure: problem("canvas_live_axe_refused", "Morrow sent nothing. A live accessibility check belongs to one Canvas Page read.", false) };
  }
  let allowedTestStudentId;
  const suppliedAsUserId = command.arguments?.morrow_as_user_id;
  if (suppliedAsUserId !== undefined) {
    const asUserId = validTestStudentId(suppliedAsUserId);
    if (!asUserId || command.kind !== "invoke_read" || operation.provider !== "canvas"
      || operation.toolName !== "canvas_show_page_courses") {
      return { failure: problem("canvas_as_user_id_refused", "Morrow sent nothing. A student view read belongs to one Canvas Page read and a decimal test student id.", false) };
    }
    const expected = await verifiedTestStudentId(binding, command.expiresAt);
    if (!expected || expected !== asUserId) {
      return { failure: problem("canvas_as_user_id_refused", "Morrow sent nothing. The read must name the course's verified test student.", false) };
    }
    allowedTestStudentId = expected;
  }
  const expectedBodySha256 = command.arguments?.morrow_expected_body_sha256;
  if (expectedBodySha256 !== undefined && (command.kind !== "invoke_write" || operation.provider !== "canvas"
    || typeof expectedBodySha256 !== "string" || !/^[0-9a-f]{64}$/.test(expectedBodySha256))) {
    return { failure: problem("canvas_whole_body_digest_refused", "Morrow sent nothing. This change carries a whole-body digest it cannot use.", false) };
  }
  const readbackInput = command.kind === "invoke_write" ? canvasOperationReadbackInputProblem(operation, command.arguments || {}) : "";
  if (readbackInput) return { failure: problem("canvas_readback_input_refused", readbackInput, true) };
  const policyFailure = await editScopeProblem(command, binding, operation);
  if (policyFailure) return { failure: policyFailure };
  const privateMoodleFile = privateMoodleStagedFileOperation(operation);
  const privateCanvasHotSpot = privateCanvasNewQuizHotSpotOperation(operation);
  const privateCanvasFile = privateCanvasCourseFileOperation(operation) || privateCanvasHotSpot;
  if (!privateMoodleFile && !privateCanvasFile && (command.privateAttachment !== undefined || command.privateAttachments !== undefined)) {
    return { failure: problem("private_attachment_refused", "A private file attachment is only accepted for one exact reviewed course-file change.", false) };
  }
  if (privateConversationPresent && !canvasConversation) {
    return { failure: problem("canvas_conversation_private_payload_refused", "This Canvas Inbox change does not match its exact private conversation payload.", false) };
  }
  if (!privateMoodleFile && !privateCanvasFile) return { binding, operation, ...(allowedTestStudentId ? { allowedTestStudentId } : {}), ...(canvasConversation ? { privateConversation } : {}) };
  if (command.kind !== "invoke_write" || (privateMoodleFile?.attachmentMode === "single" && (command.privateAttachment === undefined || command.privateAttachments !== undefined))
    || (privateMoodleFile?.attachmentMode === "multiple" && (command.privateAttachments === undefined || command.privateAttachment !== undefined))
    || (privateCanvasFile && command.privateAttachment === undefined)) {
    return { failure: privateCanvasFile
      ? problem("canvas_private_attachment_required", privateCanvasHotSpot
        ? "This Hot Spot question needs its staged private image."
        : "This Canvas course-file change needs its staged private file attachment.", true)
      : problem("moodle_private_attachment_required", "This Moodle staged-file change needs its staged private file attachment.", true) };
  }
  const privateAttachment = privateCanvasFile
    ? await privateCanvasAttachment(command.privateAttachment)
    : privateMoodleFile?.attachmentMode === "single"
      ? await privateMoodleAttachment(command.privateAttachment)
      : undefined;
  const privateAttachments = privateMoodleFile?.attachmentMode === "multiple"
    ? await privateMoodleAttachments(command.privateAttachments)
    : undefined;
  if ((privateMoodleFile?.attachmentMode === "single" && !privateAttachment)
    || (privateMoodleFile?.attachmentMode === "multiple" && !privateAttachments)
    || (privateCanvasFile && !privateAttachment)) {
    return { failure: privateCanvasFile
      ? problem("canvas_private_attachment_invalid", privateCanvasHotSpot
        ? "The staged private Hot Spot image could not be verified."
        : "The staged private Canvas file attachment could not be verified.", false)
      : problem("moodle_private_attachment_invalid", "The staged private file attachment could not be verified.", false) };
  }
  const matches = privateCanvasHotSpot
    ? privateCanvasHotSpotAttachmentMatches(command.arguments, privateAttachment)
    : privateCanvasFile
    ? privateCanvasAttachmentMatches(command.arguments, privateAttachment)
    : privateMoodleFile.attachmentMode === "multiple"
      ? privateMoodleAttachmentsMatch(command.arguments, privateAttachments, privateMoodleFile.argumentNames)
      : privateMoodleAttachmentMatches(command.arguments, privateAttachment, privateMoodleFile.argumentNames);
  if (!matches) {
    return { failure: privateCanvasFile
      ? problem("canvas_private_attachment_mismatch", privateCanvasHotSpot
        ? "The staged private image does not match this exact reviewed Hot Spot question."
        : "The staged private file does not match this exact Canvas course and folder.", false)
      : problem("moodle_private_attachment_mismatch", "The staged private file does not match this exact Moodle staged-file change.", false) };
  }
  return { binding, operation, ...(allowedTestStudentId ? { allowedTestStudentId } : {}), ...(privateAttachment ? { privateAttachment } : {}), ...(privateAttachments ? { privateAttachments } : {}) };
}

function internalCanvasCourseRead(binding, operation) {
  return operation?.provider === "canvas" && operation.readOnly === true
    ? {
        ...operation,
        morrowInternalCourseRead: {
          schema: "morrow.canvas-internal-course-read.v1",
          courseId: binding.courseId,
        },
      }
    : operation;
}

async function executeNamedCanvasReadback(binding, plan, expiresAt) {
  if (plan.progressReadOperation) {
    const attempts = Number.isSafeInteger(plan.progressAttempts) && plan.progressAttempts > 0 ? plan.progressAttempts : 6;
    const pollMs = Number.isSafeInteger(plan.progressPollMs) && plan.progressPollMs > 0 ? plan.progressPollMs : 250;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const progress = await executeOperation(
        binding,
        internalCanvasCourseRead(binding, plan.progressReadOperation),
        plan.progressArguments,
        expiresAt,
      );
      const assessed = evaluateCanvasOperationProgress(plan, progress);
      if (assessed?.settled) break;
      if (!assessed || assessed.terminal || attempt === attempts - 1) return assessed?.verification
        || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "canvas_operation_progress_unavailable" };
      if (!commandDeadlineCurrent(expiresAt)) {
        return { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "canvas_operation_deadline_expired" };
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, Math.max(1, expiresAt - Date.now()))));
    }
  }
  const readback = await executeOperation(
    binding,
    internalCanvasCourseRead(binding, plan.readOperation),
    plan.arguments,
    expiresAt,
  );
  return evaluateCanvasOperationReadback(plan, readback)
    || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "canvas_operation_readback_unavailable" };
}

/**
 * A Canvas file record carries links that are their own way in to the bytes: each one holds a signed
 * verifier. Morrow keeps a verifier out of every result it hands back, so a course file answers with
 * the record and without those links, whether the call read the file or changed it.
 */
const CANVAS_SIGNED_LINK_FIELDS = Object.freeze(["url", "preview_url", "thumbnail_url"]);

/**
 * Canvas names the bytes it stored with the saved type and the saved name, on a file row and on an
 * attachment alike. Every other Canvas record keeps its own `url`, which names a route rather than
 * the bytes.
 */
function canvasFileRecord(value) {
  return typeof value["content-type"] === "string"
    && (typeof value.filename === "string" || typeof value.display_name === "string");
}

function withoutSignedLinkFields(value) {
  if (Array.isArray(value)) return value.map((entry) => withoutSignedLinkFields(entry));
  if (!value || typeof value !== "object") return value;
  const signed = canvasFileRecord(value);
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !(signed && CANVAS_SIGNED_LINK_FIELDS.includes(key)))
    .map(([key, entry]) => [key, withoutSignedLinkFields(entry)]));
}

function withoutCanvasSignedLinks(result, provider) {
  return provider === "canvas" && result?.data !== undefined
    ? { ...result, data: withoutSignedLinkFields(result.data) }
    : result;
}

/**
 * A sign-in token, a session, or a one-time action answers with the credential itself. Morrow
 * keeps that credential out of every result it hands back, the way it keeps signed file links
 * out: the result carries the record and never the bearer secret.
 */
function withoutTokenSecretFields(value) {
  if (Array.isArray(value)) return value.map((entry) => withoutTokenSecretFields(entry));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => key !== "token")
    .map(([key, entry]) => [key, withoutTokenSecretFields(entry)]));
}

function withoutSessionCredentialSecrets(result, operation) {
  // The credential class is a route-path list, so a Canvas operation with no path (a browser
  // private read) can never hold one. The admission classifier requires a path, so it is not
  // consulted for one: asking would throw, and a read has no failure result to fall back to.
  if (operation?.provider !== "canvas" || typeof operation?.path !== "string" || result?.data === undefined) return result;
  const admission = canvasOperationAdmission(operation);
  return admission?.authority === "site" && admission?.siteClass === "session_credential"
    ? { ...result, data: withoutTokenSecretFields(result.data) }
    : result;
}

function canvasOperationList() {
  return catalogOperations().filter((entry) => entry.provider === "canvas");
}

/** The declared object-to-course binding for one Canvas write, with the object this call names. */
function canvasSemanticWrite(command, operation) {
  if (command.kind !== "invoke_write" || operation.provider !== "canvas") return null;
  const admission = canvasOperationAdmission(operation);
  // A site request is not narrowed to the selected course, so there is no course ownership to prove.
  if (admission.authority === "site" || admission.courseTarget.kind !== "semantic_course_object") return null;
  const courseTarget = admission.courseTarget;
  const target = courseTarget.target;
  const args = command.arguments || {};
  return {
    target,
    objectId: target.objectParameter ? decimalId(args[target.objectParameter]) : "",
    destination: target.destinationParameter ? args[target.destinationParameter] : undefined,
    arguments: args,
  };
}

function namedInput(value) {
  return value !== undefined && value !== null && value !== "";
}

/**
 * The inputs Morrow will not send at all, and the ones it sends only with the one value that keeps
 * the change to what was asked for, with the sentence for each. Canvas answers a name clash in the
 * destination folder by overwriting the file already there unless it is told to keep both, and that
 * would remove a file nobody asked to remove. A required value is required only of a route that
 * accepts the input.
 */
function canvasSemanticInputProblem(semantic, operation) {
  if ((semantic.target.refusedParameters || []).some((name) => namedInput(semantic.arguments[name]))) {
    return `This change names a second place for the ${semantic.target.object}, and Morrow sends it only to the one it read. It changed nothing.`;
  }
  // Canvas takes a repeat rule, a duplicate count and a series choice on the same request, and each
  // of them reaches events beyond the one Morrow reads back afterwards.
  if (canvasSemanticSeriesInput(semantic.target, semantic.arguments)) {
    return `Morrow changes one ${semantic.target.object} and reads that one back. This change would repeat, copy or extend it across a series Morrow cannot check, so it changed nothing.`;
  }
  const accepted = new Set((operation.parameters || []).map((parameter) => parameter.inputName));
  const missing = Object.entries(semantic.target.requiredInputs || {})
    .some(([name, value]) => accepted.has(name) && String(semantic.arguments[name] ?? "") !== value);
  return missing
    ? `Canvas replaces a file that already has this name unless it is told to keep both, so Morrow sends this change only with that instruction. It changed nothing.`
    : "";
}

/**
 * The selected course's own listing, read to its last page. A Canvas group is read back from the
 * course itself as well as from the group, because a group read says which course Canvas has
 * recorded and the course listing says the course still holds that group. A calendar is asked for
 * by its context code and for the whole of it, and every entry has to name that same calendar: a
 * listing Canvas did not narrow to this course says nothing about what the course holds.
 */
async function canvasSemanticCourseCollection(binding, semantic, expiresAt) {
  const collection = state.operations.get(semantic.target.courseCollectionRead);
  const args = canvasSemanticCourseCollectionArguments(semantic.target, binding.courseId);
  if (collection?.provider !== "canvas" || collection.readOnly !== true || Object.keys(args).length === 0) {
    return { collection: null, state: "unreadable" };
  }
  const listed = await executeOperation(
    binding,
    internalCanvasCourseRead(binding, collection),
    args,
    expiresAt,
  );
  return { collection, state: canvasSemanticCourseCollectionState(semantic.target, listed, semantic.objectId, binding.courseId) };
}

/**
 * Reads the object in the bound tab and freezes what that reading proves. Morrow sends the change
 * only when this exact object is the selected course's own. Nothing has been sent when this
 * refuses, so the request stays free for another attempt.
 */
async function resolveCanvasSemanticTarget(binding, operation, semantic, expiresAt) {
  const refused = problem(
    "canvas_semantic_target_course_mismatch",
    `Morrow could not confirm that this Canvas ${semantic.target.object} belongs to the selected course, so it changed nothing.`,
    true,
  );
  const multiContext = problem(
    CANVAS_MULTI_CONTEXT_REFUSAL,
    `This Canvas ${semantic.target.object} serves more than one course. Morrow changes one course at a time, so it changed nothing. Change it in Canvas, or use one that belongs to this course alone.`,
    true,
  );
  const inputProblem = canvasSemanticInputProblem(semantic, operation);
  if (inputProblem) return { failure: problem("canvas_semantic_target_input_refused", inputProblem, true) };
  // The calendar this change names is its own fact: a create says where the new object lands, and a
  // change to an existing object can move it to another calendar. Either way Morrow sends it only
  // when it names the selected course, and it refuses more than one course outright.
  const namedContext = canvasSemanticContextInputState(semantic.target, semantic.arguments, binding.courseId);
  if (namedContext === "multi_context") return { failure: multiContext };
  if (namedContext === "other_context") return { failure: refused };
  // A route that creates the object has nothing to read first: that input is the whole binding, and
  // the reading taken after the change proves the new object landed on this course's calendar.
  if (semantic.target.createsObject) {
    return namedContext === "selected_course" ? { resolution: null } : { failure: refused };
  }
  const destinationNamed = namedInput(semantic.destination);
  const destinationId = destinationNamed ? decimalId(semantic.destination) : "";
  if (destinationNamed && !destinationId) return { failure: refused };
  const readOperation = state.operations.get(semantic.target.resolverRead);
  if (!semantic.objectId || readOperation?.provider !== "canvas" || readOperation.readOnly !== true) return { failure: refused };
  const readParameter = semantic.target.readParameter || semantic.target.objectParameter;
  const read = await executeOperation(
    binding,
    internalCanvasCourseRead(binding, readOperation),
    { [readParameter]: semantic.objectId },
    expiresAt,
  );
  const context = canvasSemanticObjectContext(semantic.target, read, semantic.objectId);
  if (context.state === "multi_context") return { failure: multiContext };
  // Canvas answers for some objects, such as a file, without naming an owner at
  // all. The selected course's own complete listing naming that object is the
  // course's own statement that it holds it, so where the object names no owner
  // and that listing is required anyway, the listing is what proves the course.
  const listingProves = context.state === "unnamed_context" && semantic.target.courseCollectionProof === true;
  if (!listingProves && (context.state !== "course" || context.courseId !== binding.courseId)) return { failure: refused };
  if (semantic.target.courseCollectionProof === true) {
    const listing = await canvasSemanticCourseCollection(binding, semantic, expiresAt);
    if (listing.state !== "listed") return { failure: refused };
  }
  // Where the change lands is its own object, so it is proved from the course side as well: the
  // selected course's own complete listing has to name the destination before anything is sent.
  if (destinationId && !await canvasSemanticDestinationListed(binding, semantic.target, destinationId, expiresAt)) {
    return { failure: refused };
  }
  const version = canvasSemanticObjectVersion(semantic.target, read, semantic.objectId);
  const resolution = {
    objectId: semantic.objectId,
    courseId: binding.courseId,
    resolverTool: semantic.target.resolverRead,
    resolvedAt: new Date().toISOString(),
    snapshotDigest: await sha256(JSON.stringify(read.data)),
    ...(version ? { objectVersion: version } : {}),
    ...(destinationId ? { destinationId } : {}),
  };
  const invalid = canvasSemanticResolutionProblem(semantic.target, resolution, {
    objectId: semantic.objectId,
    courseId: binding.courseId,
    now: Date.now(),
    ...(destinationId ? { destinationId } : {}),
  });
  if (!invalid) return { resolution };
  return { failure: problem(invalid, `Morrow could not freeze a current reading of this Canvas ${semantic.target.object}, so it changed nothing.`, true) };
}

/**
 * The folder a file moves into, read from the selected course's own complete list of folders. A list
 * that could not be read to its last page is not proof.
 */
async function canvasSemanticDestinationListed(binding, target, destinationId, expiresAt) {
  const collection = state.operations.get(target.destinationCollectionRead);
  if (collection?.provider !== "canvas" || collection.readOnly !== true) return false;
  const listed = await executeOperation(
    binding,
    internalCanvasCourseRead(binding, collection),
    { course_id: binding.courseId },
    expiresAt,
  );
  return canvasSemanticCourseCollectionState(target, listed, destinationId) === "listed";
}

function semanticVerification(status, plan, detail) {
  return {
    schema: "morrow.browser-verification.v1",
    status,
    strategy: plan.strategy,
    readTool: plan.readOperation.toolName,
    ...detail,
  };
}

/**
 * Proves a deletion from the selected course's own listing when the object route still answers.
 * A listing that could not be read to its last page proves nothing either way.
 */
async function verifyCanvasSemanticAbsence(binding, semantic, fallback, expiresAt) {
  const listing = await canvasSemanticCourseCollection(binding, semantic, expiresAt);
  if (!listing.collection) return fallback;
  const plan = { strategy: "collection-omits-target", readOperation: listing.collection };
  if (listing.state === "unreadable") return semanticVerification("unconfirmed", plan, { evidence: "collection_readback_incomplete" });
  return listing.state === "listed"
    ? semanticVerification("mismatch", plan, { evidence: "target_still_present" })
    : semanticVerification("verified", plan, { evidence: "fresh_collection_omits_target" });
}

/**
 * The planned readback names the proved object: the object's own read, which is what a change to the
 * object itself is checked with; a read inside that same object, which is what a change to the
 * object's own content is checked with; or the read of an object this change created inside the
 * proved one.
 */
function canvasSemanticReadbackTarget(plan, semantic) {
  const readParameter = semantic.target.readParameter || semantic.target.objectParameter || "";
  const readId = readParameter ? decimalId(plan.arguments?.[readParameter]) : "";
  const ownRoute = plan.readOperation.toolName === semantic.target.resolverRead;
  const createdId = decimalId(plan.targetId);
  // A route that creates the object has nothing to prove beforehand, so the object it created is
  // read through the same route an existing one is read through, where Canvas names the calendar
  // that now holds it.
  if (semantic.target.createsObject) return ownRoute && createdId && readId === createdId ? "created_object" : "";
  if (readId === semantic.objectId) return ownRoute ? "object" : "content";
  return ownRoute && readId && readId === createdId && semantic.target.childParentField ? "created_child" : "";
}

/**
 * Canvas answers some changes under another name than the one they were asked for: a file's new name
 * is asked for as a name and saved as its display name, and its destination folder is asked for as a
 * parent and saved as the folder it is in. Canvas acts on the rest without keeping them, so nothing
 * reads them back.
 */
function canvasSemanticPlan(plan, semantic) {
  const names = semantic.target.readbackFields || {};
  const unsaved = semantic.target.unsavedInputs || [];
  if (Object.keys(names).length === 0 && unsaved.length === 0) return plan;
  return {
    ...plan,
    assertions: plan.assertions
      .filter((assertion) => !unsaved.includes(assertion.inputName))
      .map((assertion) => names[assertion.inputName] ? { ...assertion, paths: [[names[assertion.inputName]]] } : assertion),
  };
}

async function canvasSemanticOwnerBindingState(binding, semantic, expiresAt) {
  if (!commandDeadlineCurrent(expiresAt)) return "unconfirmed";
  const readOperation = state.operations.get(semantic.target.resolverRead);
  if (readOperation?.provider !== "canvas" || readOperation.readOnly !== true) return "unconfirmed";
  const readParameter = semantic.target.readParameter || semantic.target.objectParameter;
  const read = await executeOperation(
    binding,
    internalCanvasCourseRead(binding, readOperation),
    { [readParameter]: semantic.objectId },
    expiresAt,
  );
  const context = canvasSemanticObjectContext(semantic.target, read, semantic.objectId);
  // An object Canvas names no owner for is bound by the course's own listing,
  // the same statement the change itself was resolved against.
  const listingBinds = context.state === "unnamed_context" && semantic.target.courseCollectionProof === true;
  if (!listingBinds) {
    if (context.state !== "course") return read?.ok === true && read.truncated !== true ? "mismatch" : "unconfirmed";
    if (context.courseId !== binding.courseId) return "mismatch";
  }
  if (semantic.target.courseCollectionProof === true) {
    const listing = await canvasSemanticCourseCollection(binding, semantic, expiresAt);
    if (listing.state === "unreadable") return "unconfirmed";
    if (listing.state !== "listed") return "mismatch";
  }
  return "bound";
}

/**
 * Reads the changed thing again through its own route, compares the requested fields, and keeps the
 * reading inside the object the resolution proved. A change to the object itself has to come back as
 * the same saved object the frozen reading named, and an object this change created has to name that
 * proved object as its parent. A deletion of the object itself is also proved against the selected
 * course's own listing when the object's route still answers.
 */
async function verifyCanvasSemanticWrite(binding, operation, args, writeData, semantic, resolution, expiresAt) {
  const planned = planBrowserReadback(canvasOperationList(), operation, args, writeData);
  const plan = planned ? canvasSemanticPlan(planned, semantic) : null;
  const target = plan ? canvasSemanticReadbackTarget(plan, semantic) : "";
  if (!target) return { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "no_safe_readback_route" };
  const readback = await executeOperation(
    binding,
    internalCanvasCourseRead(binding, plan.readOperation),
    plan.arguments,
    expiresAt,
  );
  const verification = evaluateBrowserReadback(plan, readback);
  if (operation.method === "DELETE" && target === "object") {
    return verification.status === "verified" ? verification : await verifyCanvasSemanticAbsence(binding, semantic, verification, expiresAt);
  }
  if (verification.status !== "verified") return verification;
  if (target === "content") {
    const ownerState = await canvasSemanticOwnerBindingState(binding, semantic, expiresAt);
    if (ownerState === "bound") return verification;
    return semanticVerification(ownerState === "mismatch" ? "mismatch" : "unconfirmed", plan, {
      evidence: ownerState === "mismatch" ? "canvas_semantic_target_course_mismatch" : "canvas_semantic_target_course_unconfirmed",
    });
  }
  const readObjectId = ["created_child", "created_object"].includes(target) ? decimalId(plan.targetId) : semantic.objectId;
  if (canvasSemanticResolvedCourseId(semantic.target, readback, readObjectId) !== binding.courseId) {
    return semanticVerification("mismatch", plan, { evidence: "canvas_semantic_target_course_mismatch" });
  }
  // The new object's own reading has just named the selected course, which is the whole binding a
  // created object needs.
  if (target === "created_object") return verification;
  if (target === "created_child") {
    return decimalId(readback.data?.[semantic.target.childParentField]) === semantic.objectId
      ? verification
      : semanticVerification("mismatch", plan, { evidence: "canvas_semantic_target_course_mismatch" });
  }
  if (!resolution?.objectVersion) return verification;
  const version = canvasSemanticVersionState(semantic.target, resolution.objectVersion, readback, semantic.objectId);
  if (version === "same_object") return verification;
  return semanticVerification(version === "changed" ? "mismatch" : "unconfirmed", plan, {
    evidence: version === "changed" ? "object_version_changed" : "object_version_not_returned",
  });
}

function genericCanvasWriteReadback(command, operation, privateConversation) {
  return command.kind === "invoke_write"
    && operation.provider === "canvas"
    && !command.arguments?.morrow_canvas_content_guard
    && !command.arguments?.morrow_page_guard
    && !command.arguments?.morrow_new_quiz_settings_guard
    && !command.arguments?.morrow_new_quiz_lifecycle_guard
    && !command.arguments?.morrow_new_quiz_item_position_guard
    && !privateConversation
    && !privateCanvasCourseFileOperation(operation)
    && !isCanvasOperationReadback(operation);
}

// The read-only comparator Morrow keeps with the operation record. It carries
// the catalog route, its id arguments and the approved field values, so an
// unresolved change can be checked later without ever being sent again.
async function itemBankRecoveryDescriptor(operation, args, result) {
  if (operation.service !== "item_bank" || operation.readOnly) return null;
  const exactId = (value) => /^[1-9][0-9]{0,18}$/.test(String(value || "")) ? String(value) : "";
  const courseId = exactId(args.course_id);
  const bankId = exactId(args.bank_id);
  const assignmentId = exactId(args.assignment_id);
  const targetId = exactId(result?.verification?.targetId);
  const expected = args.expected_snapshot && typeof args.expected_snapshot === "object" && !Array.isArray(args.expected_snapshot)
    ? args.expected_snapshot : {};
  const read = (readTool, argumentsValue, extra = {}) => ({ readTool, arguments: argumentsValue, ...extra });
  const assertion = (inputName, paths, expectedValue) => ({ inputName, paths, expected: expectedValue });
  const descriptor = (strategy, writeMethod, assertions, extra) => ({
    schema: "morrow.canvas-recovery-descriptor.v1", strategy, writeMethod, assertions, ...extra,
  });
  const preconditionSnapshotSha256 = String(expected.entries_sha256 || expected.shares_sha256
    || expected.banks_sha256 || expected.quiz_entries_sha256 || "");
  if (operation.nickname === "rename_bank" && courseId && bankId) {
    return descriptor("updated-resource", operation.method, [assertion("title", [["title"]], String(args.title))], {
      read: read("canvas_item_bank_get_bank", { course_id: courseId, bank_id: bankId }, { targetId: bankId }),
    });
  }
  const recoveryItemId = operation.nickname === "update_item" ? exactId(args.item_id) : targetId;
  if (["update_item", "create_item"].includes(operation.nickname) && courseId && bankId && recoveryItemId) {
    const item = args.item && typeof args.item === "object" && !Array.isArray(args.item) && args.item.item
      ? args.item.item : args.item;
    const hashedAssertions = [];
    const walk = async (value, path = []) => {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        for (const key of Object.keys(value).sort()) await walk(value[key], [...path, key]);
      } else {
        hashedAssertions.push({ paths: [path, ["item", ...path]], expectedSha256: await sha256(stableJson(value)) });
      }
    };
    await walk(item);
    return descriptor("updated-resource", operation.method, [], {
      read: read("canvas_item_bank_get_item", { course_id: courseId, bank_id: bankId, item_id: recoveryItemId }, { targetId: recoveryItemId }),
      hashedAssertions,
    });
  }
  if (operation.nickname === "archive_bank" && courseId && bankId) {
    return descriptor("collection-omits-target", operation.method, [], {
      read: read("canvas_item_bank_list_banks", { course_id: courseId }, { targetId: bankId, targetField: "id" }),
    });
  }
  if (operation.nickname === "delete_entry" && courseId && bankId && exactId(args.bank_entry_id)) {
    return descriptor("collection-omits-target", operation.method, [], {
      read: read("canvas_item_bank_list_entries", { course_id: courseId, bank_id: bankId }, { targetId: String(args.bank_entry_id), targetField: "id" }),
    });
  }
  if (operation.nickname === "delete_quiz_bank_entry" && courseId && assignmentId && exactId(args.quiz_entry_id)) {
    return descriptor("collection-omits-target", operation.method, [], {
      read: read("canvas_item_bank_list_quiz_draws", { course_id: courseId, assignment_id: assignmentId }, { targetId: String(args.quiz_entry_id), targetField: "id" }),
    });
  }
  let collection;
  let assertions = [];
  let strategy = "collection-contains-target";
  if (operation.nickname === "update_quiz_draw" && courseId && assignmentId && exactId(args.quiz_entry_id)) {
    collection = read("canvas_item_bank_list_quiz_draws", { course_id: courseId, assignment_id: assignmentId });
    assertions = [assertion("id", [["id"]], String(args.quiz_entry_id)),
      ...(args.pick_count === undefined ? [] : [assertion("sample_num", [["properties", "sample_num"]], Number(args.pick_count))]),
      ...(args.points_per_item === undefined ? [] : [assertion("points_possible", [["points_possible"]], Number(args.points_per_item))])];
  } else if (operation.nickname === "add_quiz_question_to_bank" && courseId && bankId && exactId(args.item_id)) {
    collection = read("canvas_item_bank_list_entries", { course_id: courseId, bank_id: bankId });
    assertions = [assertion("entry_type", [["entry_type"]], "Item"), assertion("entry_id", [["entry_id"], ["entry", "id"]], String(args.item_id))];
  } else
  if (operation.nickname === "create_bank" && courseId) {
    collection = read("canvas_item_bank_list_banks", { course_id: courseId });
    assertions = [assertion("title", [["title"]], String(args.title)), assertion("language", [["language"]], String(args.language || "en"))];
  } else if (operation.nickname === "attach_item" && courseId && bankId) {
    collection = read("canvas_item_bank_list_entries", { course_id: courseId, bank_id: bankId });
    assertions = [assertion("entry_type", [["entry_type"]], "Item"), assertion("entry_id", [["entry_id"], ["entry", "id"]], String(args.item_id))];
  } else if (operation.nickname === "share_bank" && courseId && bankId) {
    collection = read("canvas_item_bank_list_shares", { course_id: courseId, bank_id: bankId });
    assertions = [assertion("entity_id", [["entity_id"], ["entityId"]], String(args.entity_id)), assertion("entity_type", [["entity_type"], ["entityType"]], "course"), assertion("permission", [["permission"]], "read")];
    strategy = "observed-collection-contains-target";
  } else if (["attach_bank_to_quiz", "attach_bank_entry_to_quiz"].includes(operation.nickname) && courseId && assignmentId) {
    collection = read("canvas_item_bank_list_quiz_draws", { course_id: courseId, assignment_id: assignmentId });
    assertions = operation.nickname === "attach_bank_to_quiz"
      ? [assertion("entry_type", [["entry_type"], ["quiz_entry", "entry_type"]], "Bank"), assertion("entry_id", [["entry_id"], ["entry", "id"], ["quiz_entry", "entry_id"]], bankId), assertion("position", [["position"], ["quiz_entry", "position"]], Number(args.position)), assertion("points_possible", [["points_possible"], ["quiz_entry", "points_possible"]], Number(args.points_per_item)), assertion("sample_num", [["properties", "sample_num"], ["quiz_entry", "properties", "sample_num"]], Number(args.pick_count))]
      : [assertion("entry_type", [["entry_type"], ["quiz_entry", "entry_type"]], "BankEntry"), assertion("entry_id", [["entry_id"], ["entry", "id"], ["quiz_entry", "entry_id"]], String(args.bank_entry_id)), assertion("position", [["position"], ["quiz_entry", "position"]], Number(args.position)), assertion("points_possible", [["points_possible"], ["quiz_entry", "points_possible"]], Number(args.points_per_item))];
  }
  if (!collection || assertions.length === 0) return null;
  return descriptor(strategy, operation.method, assertions, {
    collection,
    ...(/^[0-9a-f]{64}$/.test(preconditionSnapshotSha256) ? { preconditionSnapshotSha256 } : {}),
  });
}

async function canvasRecoveryDescriptor(operation, args, writeData, result) {
  const itemBank = await itemBankRecoveryDescriptor(operation, args, result);
  if (itemBank) return itemBank;
  try {
    return planCanvasRecoveryDescriptor(
      catalogOperations().filter((entry) => entry.provider === "canvas"),
      operation,
      args,
      writeData,
    );
  } catch {
    return null;
  }
}

/**
 * The setup guide reports a first course read only after one happened, so this records the course
 * one successful read reached and when. The record is replaced when a read succeeds in a different
 * course. It proves nothing to Morrow and gates nothing: it is what the guide reads instead of
 * calling a connection a completed setup.
 */
async function recordCourseRead(binding) {
  const record = {
    schema: FIRST_COURSE_READ_SCHEMA,
    provider: binding.provider,
    origin: binding.origin,
    courseId: String(binding.courseId || ""),
    courseName: String(binding.courseName || "").trim().slice(0, 200),
    sourceBindingId: binding.sourceBindingId,
    principalFingerprint: binding.principalFingerprint,
    sessionGeneration: binding.sessionGeneration,
    at: Date.now(),
  };
  await queueStorageMutation(async () => {
    const { firstCourseRead } = await chrome.storage.local.get("firstCourseRead");
    if (firstCourseReadMatchesBinding(firstCourseRead, binding)) return;
    await chrome.storage.local.set({ firstCourseRead: record });
  });
}

/**
 * Opens the offscreen document that holds the sandboxed render-check page. A
 * service worker has no document of its own, so it cannot hold that frame.
 */
async function ensureRenderCheckDocument() {
  if (typeof chrome.offscreen?.createDocument !== "function") return false;
  renderCheckDocument ??= (async () => {
    if (await chrome.offscreen.hasDocument()) return;
    await chrome.offscreen.createDocument({
      url: RENDER_CHECK_DOCUMENT_PATH,
      reasons: ["DOM_PARSER", "BLOBS", "WORKERS"],
      justification: "Parse one saved course HTML field into a detached document for render checks and run the vendored OCR worker over one scrubbed course image.",
    });
  })();
  try {
    await renderCheckDocument;
    return true;
  } catch {
    renderCheckDocument = null;
    return false;
  }
}

/** Closes the offscreen document once reading stops, so nothing is kept open between sessions. */
function scheduleRenderCheckClose() {
  if (renderCheckIdleTimer !== null) clearTimeout(renderCheckIdleTimer);
  renderCheckIdleTimer = setTimeout(() => {
    renderCheckIdleTimer = null;
    // A decoded image handle lives in the offscreen document. Closing before it
    // is scrubbed or cleared would drop the only copy of that image.
    if (hasPendingImageHandles()) return;
    renderCheckDocument = null;
    void chrome.offscreen?.closeDocument?.().catch(() => undefined);
  }, RENDER_CHECK_IDLE_MS);
}

/**
 * Runs the learner-render checks for the one saved HTML field a Canvas read
 * carries. The HTML never leaves the extension: it goes to a sandboxed page
 * whose content security policy forbids every network load, and what comes back
 * is a signal record of indexes and counts with no course text in it.
 *
 * A read that carries no HTML field, an oversized field, or an unavailable
 * sandbox produces no record at all. `course-audit.ts` then reports the render
 * evidence as not observed rather than as a passed check.
 */
async function savedHtmlRenderCheck(command, operation, result) {
  if (command.kind !== "invoke_read" || operation.provider !== "canvas" || result?.ok !== true || result.truncated === true) return null;
  const target = renderCheckField(result.data);
  if (!target || target.value.length > MAX_RENDER_CHECK_SOURCE_CHARS) return null;
  if (renderCheckIdleTimer !== null) { clearTimeout(renderCheckIdleTimer); renderCheckIdleTimer = null; }
  if (!await ensureRenderCheckDocument()) return null;
  try {
    const answer = await chrome.runtime.sendMessage({ type: RENDER_CHECK_MESSAGE_TYPE, field: target.field, html: target.value });
    return answer?.ok === true && answer.record?.schema === RENDER_CHECK_SCHEMA ? answer.record : null;
  } catch {
    return null;
  } finally {
    scheduleRenderCheckClose();
  }
}

/**
 * The A-2 live accessibility record for one Canvas Page read Morrow marked with
 * `morrow_live_axe: true`. It opens one inactive background tab, injects the
 * vendored axe build, and always closes the tab. Any failure is a not-observed
 * record, never a silent pass and never an error on the page read itself.
 */
async function savedHtmlLiveAxe(command, operation, result, binding) {
  if (command.kind !== "invoke_read" || operation.provider !== "canvas"
    || operation.toolName !== "canvas_show_page_courses" || command.arguments?.morrow_live_axe !== true) return null;
  if (result?.ok !== true || typeof result.data?.url !== "string" || !result.data.url) return null;
  const pageUrl = `${binding.origin}/courses/${binding.courseId}/pages/${encodeURIComponent(String(result.data.url))}`;
  try {
    const record = await runLiveAxeOnPage({ pageUrl, bindingOrigin: binding.origin, chromeApi: chrome, timeoutMs: 15_000 });
    return record?.schema === LIVE_AXE_SCHEMA ? record : null;
  } catch {
    return { schema: LIVE_AXE_SCHEMA, status: "not_observed", view: "teacher", reason: "live_axe_failed" };
  }
}

/** The image read arguments the gateway sends: one bound course and one exact image URL. */
function courseImageOcrArguments(command) {
  const value = command?.arguments;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = Object.keys(value).sort().join(",");
  if (keys !== "courseId,sourceBindingId,url") return null;
  if (typeof value.sourceBindingId !== "string" || !/^[A-Za-z0-9_.:@-]{1,160}$/.test(value.sourceBindingId)) return null;
  if (typeof value.courseId !== "string" || !/^[1-9][0-9]{0,18}$/.test(value.courseId)) return null;
  if (typeof value.url !== "string" || !value.url || value.url.length > 2000) return null;
  return { sourceBindingId: value.sourceBindingId, courseId: value.courseId, url: value.url };
}

/**
 * The exact same-origin Canvas file URL Morrow reads. Only the three course file
 * shapes are allowed, SVG is refused because it is text, and the submission and
 * conversation routes stay outside the scope even when Canvas would serve them.
 */
function courseImageUrlAllowed(rawUrl, binding) {
  let url;
  try { url = new URL(rawUrl, binding.origin); } catch { return null; }
  if (url.protocol !== "https:" || url.origin !== binding.origin || url.username || url.password) return null;
  if (/(?:\/|^)(?:submissions|conversations)(?:\/|$)/i.test(url.pathname)
    || /\/users\/self\/files(?:\/|$)/i.test(url.pathname)) return null;
  if (/\.svg$/i.test(url.pathname)) return null;
  const allowed = /^\/(?:courses\/[1-9][0-9]{0,18}\/files\/[1-9][0-9]{0,18}(?:\/(?:preview|download))?|files\/[1-9][0-9]{0,18}(?:\/(?:preview|download))?|users\/[1-9][0-9]{0,18}\/files\/[1-9][0-9]{0,18}(?:\/(?:preview|download))?)$/i;
  return allowed.test(url.pathname) ? url : null;
}

/** The supported raster mime type of the exact bytes, or null. SVG never has a binary magic. */
function courseImageMagicType(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8) return null;
  const starts = (prefix) => bytes.byteLength >= prefix.length && prefix.every((byte, index) => bytes[index] === byte);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return "image/gif";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return null;
}

function imageReply(command, body) {
  return sendResult(command, true, body, null);
}

/** Cancels an unconsumed fetch response body without waiting on provider cleanup. */
function cancelResponseBody(response) {
  try {
    const cancellation = response?.body?.cancel?.();
    if (cancellation && typeof cancellation.catch === "function") void cancellation.catch(() => {});
  } catch {}
}

/** Reads one course image with the teacher's session, then hands only its bytes to offscreen OCR. */
async function handleImageOcr(command) {
  const args = courseImageOcrArguments(command);
  if (!args) {
    return imageReply(command, { schema: "morrow.bridge.image-ocr.v1", ok: false, status: "image_unavailable" });
  }
  const binding = await bindingFor(args.sourceBindingId);
  if (!binding || binding.provider !== "canvas" || binding.runtimeVerified !== true
    || String(binding.courseId) !== args.courseId) {
    return imageReply(command, { schema: "morrow.bridge.image-ocr.v1", ok: false, status: "image_unavailable" });
  }
  const url = courseImageUrlAllowed(args.url, binding);
  if (!url) {
    return imageReply(command, { schema: "morrow.bridge.image-ocr.v1", ok: false, status: "image_unavailable" });
  }
  if (!await ensureRenderCheckDocument()) {
    return imageReply(command, { schema: "morrow.bridge.image-ocr.v1", ok: false, status: "image_withheld_ocr_unavailable" });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IMAGE_OCR_TIMEOUT_MS);
  try {
    const response = await fetch(url.href, {
      credentials: "include",
      redirect: "follow",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    if (!response.ok) {
      cancelResponseBody(response);
      return imageReply(command, { schema: "morrow.bridge.image-ocr.v1", ok: false, status: "image_unavailable" });
    }
    let finalUrl;
    try { finalUrl = new URL(response.url); } catch { finalUrl = null; }
    if (!finalUrl || finalUrl.protocol !== "https:" || finalUrl.origin !== binding.origin
      || /(?:\/|^)(?:submissions|conversations)(?:\/|$)/i.test(finalUrl.pathname)
      || /\/users\/self\/files(?:\/|$)/i.test(finalUrl.pathname) || /\.svg$/i.test(finalUrl.pathname)) {
      cancelResponseBody(response);
      return imageReply(command, { schema: "morrow.bridge.image-ocr.v1", ok: false, status: "image_unavailable" });
    }
    if (responseContentType(response.headers.get("content-type")) === "image/svg+xml") {
      cancelResponseBody(response);
      return imageReply(command, { schema: "morrow.bridge.image-ocr.v1", ok: false, status: "image_unavailable" });
    }
    const bytes = await boundedResponseBytes(response, IMAGE_OCR_MAX_BYTES, controller.signal);
    if (!courseImageMagicType(bytes)) {
      return imageReply(command, { schema: "morrow.bridge.image-ocr.v1", ok: false, status: "image_unavailable" });
    }
    const answer = await chrome.runtime.sendMessage({ type: IMAGE_OCR_MESSAGE_TYPE, bytesBase64: bytesToBase64(bytes) });
    if (!answer || answer.ok !== true || typeof answer.handle !== "string" || !Array.isArray(answer.words)) {
      return imageReply(command, {
        schema: "morrow.bridge.image-ocr.v1",
        ok: false,
        status: typeof answer?.status === "string" ? answer.status : "image_withheld_ocr_unavailable",
      });
    }
    pendingImageHandles.set(answer.handle, Date.now() + IMAGE_HANDLE_TTL_MS);
    return imageReply(command, {
      schema: "morrow.bridge.image-ocr.v1",
      ok: true,
      handle: answer.handle,
      words: answer.words,
      width: answer.width,
      height: answer.height,
      ocr_status: answer.ocr_status,
    });
  } catch {
    return imageReply(command, { schema: "morrow.bridge.image-ocr.v1", ok: false, status: "image_unavailable" });
  } finally {
    clearTimeout(timer);
    if (!hasPendingImageHandles()) scheduleRenderCheckClose();
  }
}

/** The scrub arguments: one handle to paint the exact word indexes, or one handle to clear. */
function courseImageScrubArguments(command) {
  const value = command?.arguments;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (typeof value.handle !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value.handle)) return null;
  if (value.clear === true) {
    return Object.keys(value).sort().join(",") === "clear,handle" ? { handle: value.handle, clear: true } : null;
  }
  if (Object.keys(value).sort().join(",") !== "handle,mask_indexes") return null;
  if (!Array.isArray(value.mask_indexes) || value.mask_indexes.length > 2_000_000) return null;
  if (value.mask_indexes.some((index) => !Number.isSafeInteger(index) || index < 0)) return null;
  return { handle: value.handle, maskIndexes: value.mask_indexes };
}

/** Paints every masked box in opaque black, or clears the handle. The words never return. */
async function handleImageScrub(command) {
  const args = courseImageScrubArguments(command);
  if (!args) {
    return imageReply(command, { schema: "morrow.bridge.image-scrub.v1", ok: false, status: "image_withheld" });
  }
  if (!await ensureRenderCheckDocument()) {
    pendingImageHandles.delete(args.handle);
    return imageReply(command, { schema: "morrow.bridge.image-scrub.v1", ok: false, status: "image_withheld" });
  }
  try {
    const answer = await chrome.runtime.sendMessage(args.clear
      ? { type: IMAGE_SCRUB_MESSAGE_TYPE, handle: args.handle, clear: true }
      : { type: IMAGE_SCRUB_MESSAGE_TYPE, handle: args.handle, maskIndexes: args.maskIndexes });
    pendingImageHandles.delete(args.handle);
    if (args.clear) {
      return imageReply(command, { schema: "morrow.bridge.image-scrub.v1", ok: true });
    }
    if (!answer || answer.ok !== true || typeof answer.image !== "string" || typeof answer.digest !== "string") {
      return imageReply(command, {
        schema: "morrow.bridge.image-scrub.v1",
        ok: false,
        status: typeof answer?.status === "string" ? answer.status : "image_withheld",
      });
    }
    return imageReply(command, {
      schema: "morrow.bridge.image-scrub.v1",
      ok: true,
      image: answer.image,
      width: answer.width,
      height: answer.height,
      masked_word_count: answer.masked_word_count,
      ocr_status: answer.ocr_status,
      digest: answer.digest,
    });
  } catch {
    pendingImageHandles.delete(args.handle);
    return imageReply(command, { schema: "morrow.bridge.image-scrub.v1", ok: false, status: "image_withheld" });
  } finally {
    if (!hasPendingImageHandles()) scheduleRenderCheckClose();
  }
}

/**
 * Short-lived, unguarded field pre-images for verified field restores. Each entry is keyed by the
 * bridge operation id and holds only the asserted input names and values the extension read before
 * a write. An entry never enters a public result, is capped at 8 KB, and expires quickly.
 */
const RESTORE_PREIMAGE_TTL_MS = 15 * 60_000;
const RESTORE_PREIMAGE_MAX_BYTES = 8 * 1024;
const restorePreImages = new Map();

function retainRestorePreImage(operationId, preImage) {
  if (!operationId || !preImage || typeof preImage !== "object") return;
  const entries = Object.entries(preImage)
    .filter(([inputName, values]) => typeof inputName === "string" && Array.isArray(values) && values.length > 0)
    .map(([inputName, values]) => ({ inputName, values }));
  if (entries.length === 0) return;
  let json;
  try { json = JSON.stringify(entries); } catch { return; }
  if (new TextEncoder().encode(json).length > RESTORE_PREIMAGE_MAX_BYTES) return;
  restorePreImages.set(operationId, { entries, expiresAt: Date.now() + RESTORE_PREIMAGE_TTL_MS });
  // Keep the map bounded and drop anything past its short lifetime.
  const now = Date.now();
  for (const [key, entry] of restorePreImages) {
    if (entry.expiresAt <= now) restorePreImages.delete(key);
  }
  while (restorePreImages.size > 500) {
    const oldest = restorePreImages.keys().next().value;
    if (oldest === undefined) break;
    restorePreImages.delete(oldest);
  }
}

async function handleRestorePreimageGet(command) {
  const argumentsValue = command.arguments;
  const valid = argumentsValue && typeof argumentsValue === "object" && !Array.isArray(argumentsValue)
    && Object.keys(argumentsValue).every((key) => ["operation_id", "clear"].includes(key))
    && typeof argumentsValue.operation_id === "string" && /^[A-Za-z0-9_.:-]{8,160}$/.test(argumentsValue.operation_id)
    && (argumentsValue.clear === undefined || typeof argumentsValue.clear === "boolean");
  if (!valid) {
    return sendResult(command, false, null, problem("restore_preimage_args_invalid", "Morrow sent an invalid restore pre-image request.", false));
  }
  const operationId = argumentsValue.operation_id;
  const entry = restorePreImages.get(operationId);
  if (!entry || entry.expiresAt <= Date.now()) {
    restorePreImages.delete(operationId);
    return sendResult(command, true, { schema: "morrow.bridge.restore-preimage.v1", found: false }, null);
  }
  const reply = { schema: "morrow.bridge.restore-preimage.v1", found: true, entries: entry.entries };
  if (argumentsValue.clear === true) restorePreImages.delete(operationId);
  return sendResult(command, true, reply, null);
}

async function readRevisionBody(binding, toolName, args, expiresAt) {
  const operation = state.operations.get(toolName);
  if (!operation || operation.readOnly !== true) return undefined;
  const result = await executeOperation(binding, internalCanvasCourseRead(binding, operation), args, expiresAt);
  if (!result?.ok || !result.data || typeof result.data !== "object") return undefined;
  return result.data;
}

/**
 * Two reads, then compare the stable body of the revision Canvas held before the change with the
 * body of the latest revision. Verified only when they match. The default catalog readback reads
 * the prior revision alone, which cannot prove the revert landed.
 */
async function verifyPageRevert(binding, operation, args, expiresAt, replacedRevisionId) {
  if (operation?.toolName !== "canvas_revert_to_revision_courses") return undefined;
  const courseId = args?.course_id;
  const urlOrId = args?.url_or_id;
  const revisionId = args?.revision_id;
  if (typeof courseId !== "string" || typeof urlOrId !== "string" || typeof revisionId !== "string") {
    return { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "page_revert_arguments_missing" };
  }
  try {
    const latest = await readRevisionBody(binding, "canvas_show_revision_courses_latest", { course_id: courseId, url_or_id: urlOrId }, expiresAt);
    if (!latest) return { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "page_revert_read_unavailable" };
    const prior = await readRevisionBody(binding, "canvas_show_revision_courses_revision_id", { course_id: courseId, url_or_id: urlOrId, revision_id: revisionId }, expiresAt);
    if (!prior) return { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "page_revert_read_unavailable" };
    return evaluatePageRevert({ latest, prior, revisionId, replacedRevisionId });
  } catch {
    return { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "page_revert_read_failed" };
  }
}

/**
 * Reads the target once before a single-target Canvas update, so the result can
 * say whether the write changed anything. A failed read leaves no pre-image and
 * never blocks the write; a create or a delete has no pre-image to take.
 */
async function canvasWritePreImage(binding, operation, args, expiresAt) {
  if (operation.provider !== "canvas" || !["PUT", "PATCH"].includes(operation.method)) return undefined;
  if (args?.morrow_canvas_content_guard || args?.morrow_page_guard || args?.morrow_new_quiz_settings_guard
    || args?.morrow_new_quiz_lifecycle_guard || args?.morrow_new_quiz_item_position_guard) return undefined;
  try {
    const plan = planBrowserReadback(catalogOperations().filter((entry) => entry.provider === "canvas"), operation, args, undefined);
    if (!plan || !supportsReadbackPreImage(plan)) return undefined;
    const read = await executeOperation(
      binding,
      internalCanvasCourseRead(binding, plan.readOperation),
      plan.arguments,
      expiresAt,
    );
    return readbackPreImage(plan, read);
  } catch {
    return undefined;
  }
}

async function sendExecution(command, binding, operation, privateAttachment, privateConversation, privateAttachments, allowedTestStudentId) {
  if (await bridgeCommandCancelled(command)) return "known";
  const semantic = canvasSemanticWrite(command, operation);
  let semanticResolution = null;
  if (semantic) {
    const resolved = await resolveCanvasSemanticTarget(binding, operation, semantic, command.expiresAt);
    if (resolved.failure) {
      sendResult(command, false, null, resolved.failure);
      return "known";
    }
    semanticResolution = resolved.resolution;
  }
  if (await bridgeCommandCancelled(command)) return "known";
  const dispatched = semanticResolution ? { ...operation, morrowSemanticResolution: semanticResolution } : operation;
  if (command.kind === "invoke_write" && !markBridgeEffectPossible(command)) return "known";
  const preRevertLatest = command.kind === "invoke_write" && operation.toolName === "canvas_revert_to_revision_courses"
    && typeof command.arguments?.course_id === "string" && typeof command.arguments?.url_or_id === "string"
    ? await readRevisionBody(
      binding,
      "canvas_show_revision_courses_latest",
      { course_id: command.arguments.course_id, url_or_id: command.arguments.url_or_id },
      command.expiresAt,
    ).catch(() => undefined)
    : undefined;
  const replacedRevisionId = preRevertLatest?.revision_id != null ? String(preRevertLatest.revision_id) : undefined;
  const preImage = !semanticResolution && !privateConversation && !privateAttachment && !(privateAttachments?.length)
    ? await canvasWritePreImage(binding, operation, command.arguments || {}, command.expiresAt)
    : undefined;
  // Keep the unguarded field pre-image only long enough for one verified settle to encrypt it. A
  // guarded patch, a create, and a delete have none, so no field restore point is written for them.
  if (preImage && command.kind === "invoke_write") retainRestorePreImage(command.operationId, preImage);
  let result = await executeOperation(binding, dispatched, command.arguments || {}, command.expiresAt, privateAttachment, privateConversation, privateAttachments, allowedTestStudentId);
  // A change can move the course site tab itself, so nothing kept from before it is used again.
  if (command.kind === "invoke_write") forgetSiteAnchorVerification(binding.siteAnchorId);
  if (!result?.ok) {
    // A read, or a write refused before it was sent, can try the school's silent sign-in once. A
    // write that may already have left Morrow is never retried; it keeps its careful failure.
    const retried = await silentReSignInRetry(command, result, binding, dispatched, privateAttachment, privateConversation, privateAttachments, { allowedTestStudentId }).catch(() => null);
    if (retried) {
      binding = retried.binding;
      result = retried.result;
      if (command.kind === "invoke_write") forgetSiteAnchorVerification(binding.siteAnchorId);
    }
  }
  if (!result?.ok) {
    const unknown = result?.outcomeUnknown === true || (result?.sent === true && command.kind === "invoke_write" && (
      !Number.isInteger(result.status)
      || (operation.provider === "moodle" && result.verification?.status !== "verified" && result.error !== "moodle_form_validation_failed")
    ));
    const message = privateCanvasNewQuizHotSpotOperation(operation)
      ? hotSpotFailureMessage(result?.error)
      : privateCanvasCourseFileOperation(operation)
      ? "Canvas could not complete the staged file change."
      : privateAttachment || privateAttachments
        ? "Moodle could not complete the staged file change."
        : privateConversation
        ? "Canvas could not complete the Inbox message."
        : errorMessage(result?.error || `Canvas returned HTTP ${result?.status || 0}`).slice(0, 900);
    // An unknown outcome is exactly the case a later check has to resolve, so the
    // comparator is retained here too. Only the arguments are available; a create
    // keeps the parent-collection read that can still show a duplicate.
    const unresolvedDescriptor = unknown && genericCanvasWriteReadback(command, operation, privateConversation)
      ? await canvasRecoveryDescriptor(operation, command.arguments || {}, undefined, result)
      : null;
    // The status decides the code here rather than the page result's own
    // outcome field, because an in-page executor runs in a world the site can
    // reach. A claim of uncertainty is still honoured: it only ever holds a
    // change back.
    const code = bridgeWriteFailureCode({
      unknown,
      sent: result?.sent,
      provider: operation.provider,
      kind: command.kind,
      status: result?.status,
      error: result?.error,
    });
    // What the provider was told, for a read and for a change alike: whether the
    // request left Morrow and the status it answered. Without it a change that
    // Canvas rejected reads as though Morrow never sent it.
    const providerFailure = {
      schema: "morrow.canvas-browser-failure.v1",
      provider: operation.provider,
      sent: result?.sent === true,
      ...(Number.isInteger(result?.status) ? { status: result.status } : {}),
    };
    sendResult(
      command,
      false,
      unresolvedDescriptor ? { schema: "morrow.canvas-browser-result.v1", readDescriptor: unresolvedDescriptor } : providerFailure,
      // An executor states its reason as a token and then explains it, as
      // `new_quiz_lifecycle_stale: The course New Quiz list changed after
      // review.` The refusal field carries one token, so the token is taken from
      // the front of that message. Sending the whole sentence there failed the
      // field's own rule and the reason was dropped, leaving a change that could
      // not be sent with nothing to say about why.
      problem(code, message, !unknown, result?.sent === false ? refusalToken(result?.error) : undefined),
    );
    return unknown ? "unknown" : "known";
  }
  let verification;
  let readDescriptor = null;
  if (command.kind === "invoke_write") {
    const privateHotSpot = privateCanvasNewQuizHotSpotOperation(operation);
    const guardedCanvasContent = command.arguments?.morrow_canvas_content_guard;
    const guardedPage = command.arguments?.morrow_page_guard;
    const guardedNewQuizSettings = command.arguments?.morrow_new_quiz_settings_guard;
    const guardedNewQuizLifecycle = command.arguments?.morrow_new_quiz_lifecycle_guard;
    const guardedNewQuizItemLifecycle = command.arguments?.morrow_new_quiz_item_lifecycle_guard;
    const guardedNewQuizItemPosition = command.arguments?.morrow_new_quiz_item_position_guard;
    const newQuizResponseBound = [
      "canvas_set_course_level_accommodations",
      "canvas_set_quiz_level_accommodations",
      "canvas_create_quiz_report_course_id_quizzes_assignment_id_reports_post",
    ].includes(operation.toolName);
    const guardedItemBank = operation.service === "item_bank";
    const dueDateOnlyAssignment = operation.provider === "canvas" && operation.toolName === "canvas_edit_assignment"
      && Object.hasOwn(command.arguments || {}, "assignment_due_at")
      && Object.keys(command.arguments || {}).every((field) => ["course_id", "id", "assignment_due_at"].includes(field));
    const namedCanvasReadback = operation.provider === "canvas" && isCanvasOperationReadback(operation);
    const semanticReadback = Boolean(semantic) && !guardedCanvasContent && !guardedPage && !guardedNewQuizSettings && !guardedNewQuizLifecycle && !guardedNewQuizItemLifecycle && !guardedNewQuizItemPosition && !privateConversation && !namedCanvasReadback;
    const namedPlan = namedCanvasReadback
      ? planCanvasOperationReadback(catalogOperations().filter((entry) => entry.provider === "canvas"), operation, command.arguments || {}, result.data)
      : null;
    // A sign-in token, a session, or a one-time action keeps no field afterwards that names what
    // changed, so no readback plan is built for one even when a route shape resembles a readable
    // one: the write is reported unconfirmed rather than checked against a meaningless read.
    const sessionCredentialWrite = operation.provider === "canvas" && typeof operation.path === "string" && canvasOperationAdmission(operation)?.siteClass === "session_credential";
    const plan = guardedCanvasContent || guardedPage || guardedNewQuizSettings || guardedNewQuizLifecycle || guardedNewQuizItemLifecycle || guardedNewQuizItemPosition || newQuizResponseBound || guardedItemBank || privateConversation || privateCanvasCourseFileOperation(operation) || privateHotSpot || operation.provider !== "canvas" || namedCanvasReadback || semanticReadback || sessionCredentialWrite ? null : planBrowserReadback(catalogOperations().filter((entry) => entry.provider === "canvas"), operation, command.arguments || {}, result.data);
    readDescriptor = genericCanvasWriteReadback(command, operation, privateConversation)
      ? await canvasRecoveryDescriptor(operation, command.arguments || {}, result.data, result)
      : null;
    if (operation.provider === "moodle") {
      verification = result.verification || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "moodle_verification_missing" };
    } else if (guardedCanvasContent) {
      verification = result.verification || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "canvas_content_verification_missing" };
    } else if (guardedPage) {
      verification = result.verification || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "page_verification_missing" };
    } else if (guardedNewQuizSettings) {
      verification = result.verification || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "new_quiz_settings_verification_missing" };
    } else if (guardedNewQuizLifecycle) {
      verification = result.verification || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "new_quiz_lifecycle_verification_missing" };
    } else if (guardedNewQuizItemLifecycle) {
      verification = result.verification || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "new_quiz_item_lifecycle_verification_missing" };
    } else if (guardedNewQuizItemPosition) {
      verification = result.verification || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "new_quiz_item_position_verification_missing" };
    } else if (newQuizResponseBound) {
      verification = result.verification || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "new_quiz_response_verification_missing" };
    } else if (guardedItemBank) {
      verification = result.verification || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "item_bank_verification_missing" };
    } else if (dueDateOnlyAssignment) {
      verification = result.verification || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "assignment_due_date_verification_missing" };
    } else if (namedCanvasReadback) {
      verification = namedPlan
        ? await executeNamedCanvasReadback(binding, namedPlan, command.expiresAt)
        : { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "canvas_operation_readback_plan_unavailable" };
    } else if (privateConversation) {
      verification = result.verification || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "canvas_conversation_verification_missing" };
    } else if (privateCanvasCourseFileOperation(operation)) {
      verification = result.verification || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "canvas_file_transfer_verification_missing" };
    } else if (privateHotSpot) {
      verification = canvasNewQuizHotSpotVerification(operation, command.arguments || {}, result)
        || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "canvas_hot_spot_verification_invalid" };
    } else if (operation.toolName === "canvas_revert_to_revision_courses") {
      verification = await verifyPageRevert(binding, operation, command.arguments || {}, command.expiresAt, replacedRevisionId)
        || { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "page_revert_verification_missing" };
    } else if (semanticReadback) {
      verification = await verifyCanvasSemanticWrite(binding, operation, command.arguments || {}, result.data, semantic, semanticResolution, command.expiresAt);
    } else if (plan) {
      const readback = await executeOperation(
        binding,
        internalCanvasCourseRead(binding, plan.readOperation),
        plan.arguments,
        command.expiresAt,
      );
      verification = evaluateBrowserReadback(plan, readback, preImage);
      // Canvas answers some deletions by still returning the record. The plan's
      // listing is then the proof, so it is read before the result is reported.
      if (verification.status !== "verified" && plan.fallback) {
        const listing = await executeOperation(
          binding,
          internalCanvasCourseRead(binding, plan.fallback.readOperation),
          plan.fallback.arguments,
          command.expiresAt,
        );
        const settled = evaluateBrowserReadback(plan.fallback, listing);
        if (settled.status === "verified" || verification.status !== "mismatch") verification = settled;
      }
    } else {
      verification = { schema: "morrow.browser-verification.v1", status: "unconfirmed", reason: "no_safe_readback_route" };
    }
  }
  const publicResult = withoutSessionCredentialSecrets(withoutCanvasSignedLinks(
    privateAttachment || privateAttachments || privateConversation ? withoutPrivateAttachment(result) : result,
    operation.provider,
  ), operation);
  if (command.kind === "invoke_read" && operation.toolName === "canvas_return_test_student_for_course") {
    recordTestStudentId(binding, publicResult?.data);
  }
  const renderCheck = await savedHtmlRenderCheck(command, operation, publicResult);
  const liveAxe = await savedHtmlLiveAxe(command, operation, publicResult, binding);
  sendResult(command, true, { schema: "morrow.canvas-browser-result.v1", ...publicResult, provider: operation.provider, ...(verification ? { verification } : {}), ...(readDescriptor ? { readDescriptor } : {}), ...(semanticResolution ? { semanticResolution } : {}), ...(renderCheck ? { renderCheck } : {}), ...(liveAxe ? { liveAxe } : {}) }, null);
  // The answer is already sent. A storage failure here loses one setup-guide line, never a result.
  if (command.kind === "invoke_read") await recordCourseRead(binding).catch(() => undefined);
  return "known";
}

async function sendCheckedCommand(command, context) {
  if (context.failure) return sendResult(command, false, null, context.failure);
  return await sendExecution(command, context.binding, context.operation, context.privateAttachment, context.privateConversation, context.privateAttachments, context.allowedTestStudentId);
}

async function reserveWriteAtHead(command) {
  return await queueStorageMutation(async (lease) => {
    const context = await commandContext(command, { lease });
    if (context.failure) return context;
    const refusal = await reserveReceiptNow(command);
    if (refusal) return { failure: refusal };
    return context;
  });
}

async function handleQueuedWrite(command) {
  const reservation = await reserveWriteAtHead(command);
  if (await bridgeCommandCancelled(command)) return "known";
  if (reservation.failure) {
    sendResult(command, false, null, reservation.failure);
    return "known";
  }
  const beforeSend = await commandContext(command);
  if (await bridgeCommandCancelled(command)) return "known";
  if (beforeSend.failure) {
    sendResult(command, false, null, beforeSend.failure);
    return "known";
  }
  const pageMissing = await editScopePageMissingProblem(command, beforeSend.binding, beforeSend.operation);
  if (await bridgeCommandCancelled(command)) return "known";
  if (pageMissing) {
    sendResult(command, false, null, pageMissing);
    return "known";
  }
  return await sendExecution(command, beforeSend.binding, beforeSend.operation, beforeSend.privateAttachment, beforeSend.privateConversation, beforeSend.privateAttachments);
}

function maintenanceCode(error) {
  return error instanceof BridgeMaintenanceError ? error.code : "bridge_maintenance_unavailable";
}

async function handleTrackedWrite(command) {
  const effectReceiptId = command.outerGrant?.effectReceiptId;
  try {
    await bridgeMaintenance.beginWrite({ operationId: command.operationId, effectReceiptId });
  } catch (error) {
    return sendResult(command, false, null, problem(maintenanceCode(error), "Morrow cannot begin this course change while Bridge update status is uncertain.", true));
  }
  let outcome = "unknown";
  try {
    if (await bridgeCommandCancelled(command)) {
      outcome = "known";
      return "known";
    }
    const context = await commandContext(command);
    if (await bridgeCommandCancelled(command)) {
      outcome = "known";
      return "known";
    }
    if (context.failure) {
      outcome = "known";
      return sendResult(command, false, null, context.failure);
    }
    outcome = await queueBindingWrite(context.binding.sourceBindingId, () => handleQueuedWrite(command));
  } catch {
    // The same flag that raises uncertainty after dispatch settles it before dispatch.
    if (!bridgeCommandEffectPossible(command)) {
      outcome = "known";
      return sendResult(command, false, null, problem("bridge_request_failed", "Morrow could not prepare this course change, and sent nothing to the course.", true));
    }
    return sendResult(command, false, null, problem("write_outcome_unknown", "Morrow could not determine the result of this course change. Check the existing course before another change.", false));
  } finally {
    if (bridgeCommandEndedAfterEffect(command)) outcome = "unknown";
    try { await bridgeMaintenance.finishWrite(command.operationId, outcome); } catch { /* The durable receipt remains a safe update fence. */ }
  }
}

async function handleCommand(command) {
  if (command.kind === "invoke_write") return await handleTrackedWrite(command);
  if (await bridgeCommandCancelled(command)) return "known";
  const context = await commandContext(command);
  if (await bridgeCommandCancelled(command)) return "known";
  if (context.failure) return sendResult(command, false, null, context.failure);
  return await sendCheckedCommand(command, context);
}

/** The one course a recovery request names, or the reason Morrow's request is refused. Only Morrow receives these answers. */
function bridgeBindingRecover(command) {
  if (!command || command.protocolVersion !== PROTOCOL_VERSION || command.kind !== "binding_recover"
    || Object.keys(command).some((key) => !["schema", "protocolVersion", "requestId", "operationId", "kind", "sourceBindingId", "generation", "createdAt", "expiresAt"].includes(key))
    || typeof command.sourceBindingId !== "string" || !/^[A-Za-z0-9_.:@-]{1,160}$/.test(command.sourceBindingId)) {
    return { refused: "binding_recover_invalid" };
  }
  if (command.generation !== state.generation || !Number.isSafeInteger(command.expiresAt) || Date.now() > command.expiresAt) {
    return { refused: "binding_recover_stale" };
  }
  return { sourceBindingId: command.sourceBindingId };
}

/**
 * Morrow asks for a saved course whose tab is closed. The Bridge proves the course again the same
 * way a command would: it moves to an open tab of that site where the page names the same signed-in
 * account, or, when the person leaves automatic opening on and Chrome still grants the site, opens
 * the course once and checks the account there. It reads nothing from the course, and it publishes
 * the binding before it answers, so Morrow admits a command only on that published proof.
 */
const bindingRecoveries = new Map();

async function recoverBindingForMorrow(sourceBindingId) {
  // Requests that arrive together for one course share one attempt, so they open one tab.
  const running = bindingRecoveries.get(sourceBindingId);
  if (running) return await running;
  const attempt = recoverBindingOnce(sourceBindingId).finally(() => bindingRecoveries.delete(sourceBindingId));
  bindingRecoveries.set(sourceBindingId, attempt);
  return await attempt;
}

async function recoverBindingOnce(sourceBindingId) {
  const authorityGeneration = state.courseDataAuthorityGeneration;
  const stored = await storage();
  const binding = (stored.bindings || []).find((candidate) => candidate.sourceBindingId === sourceBindingId);
  if (!binding?.siteAnchorId || binding.runtimeVerified !== true) return false;
  const anchor = anchorForBinding(binding, stored.siteAnchors);
  if (!anchor) return false;
  let verified = await siteAnchorMatches(anchor, { fresh: true });
  if (!verified && stored.openPlatformWhenNeeded !== false) {
    let originPermission;
    try { originPermission = permissionPattern(anchor.origin); } catch { return false; }
    if (await chrome.permissions.contains({ origins: [originPermission] }).catch(() => false)) {
      verified = (await openPlatform(binding.siteAnchorId, sourceBindingId).catch(() => null))?.verified === true;
    }
  }
  if (!await courseDataAuthorityCurrent(authorityGeneration)) return false;
  await publishBindings();
  return verified && (await bindingFor(sourceBindingId))?.runtimeVerified === true;
}

async function handleBindingRecover(command) {
  const request = bridgeBindingRecover(command);
  if (request.refused) return sendResult(command, false, null, problem(request.refused, "Morrow sent an invalid request to reopen a course.", false));
  try {
    const recovered = await recoverBindingForMorrow(request.sourceBindingId);
    return sendResult(command, true, { recovered }, null);
  } catch {
    return sendResult(command, false, null, problem("binding_recover_failed", "Morrow Bridge could not reopen this course. Open it in Chrome and try again.", true));
  }
}

async function handleEditPolicySet(command) {
  try {
    const policySet = bridgePolicySet(command);
    if (await bridgeCommandCancelled(command)) return;
    const result = await applyBridgePolicySet(policySet, command);
    return sendResult(command, true, result, null);
  } catch (error) {
    const code = policyCode(error);
    return sendResult(command, false, null, problem(code, "Morrow could not apply the selected course Edit policy.", code !== "edit_policy_set_stale"));
  }
}

async function handleEditPolicyOptionsGet(command) {
  try {
    const sourceBindingId = bridgePolicyOptionsGet(command);
    return sendResult(command, true, await editPolicyOptions(sourceBindingId), null);
  } catch (error) {
    const code = policyCode(error);
    return sendResult(command, false, null, problem(code, "Morrow could not read the selected course Edit actions.", code !== "edit_policy_options_stale"));
  }
}

async function handleUiState(command) {
  try {
    const uiState = bridgeUiState(command);
    if (await bridgeCommandCancelled(command)) return;
    const result = await applyBridgeUiState(uiState);
    return sendResult(command, true, result, null);
  } catch (error) {
    const code = error?.message === "ui_state_stale" ? "ui_state_stale" : "ui_state_invalid";
    return sendResult(command, false, null, problem(code, "Morrow Bridge could not accept the list of reviews that wait.", code !== "ui_state_stale"));
  }
}

async function handleBridgeMaintenance(command) {
  try {
    const beforeMutation = async () => {
      if (await bridgeCommandCancelled(command)) throw new BridgeMaintenanceError("bridge_maintenance_request_stale");
    };
    return sendResult(command, true, await bridgeMaintenance.control(command.maintenance, { beforeMutation }), null);
  } catch (error) {
    return sendResult(command, false, null, problem(maintenanceCode(error), "Morrow could not complete the private Bridge update control.", false));
  }
}

async function handleBridgeMessage(message, owner) {
  if (message?.schema === "morrow.bridge.ready.v1") {
    // Morrow answers the connection request with the connector identity it accepted. Keeping that
    // answer lets status() compare it with what this extension is now, instead of treating an open
    // connection as proof that the two are the same build.
    state.accepted = {
      generation: message.generation,
      extensionId: message.acceptedExtensionId,
      catalogDigest: message.catalogDigest,
    };
    state.generation = message.generation;
    return;
  }
  if (message?.schema === "morrow.bridge.ping.v1" && message.generation === state.generation) {
    state.socket?.send(JSON.stringify({ schema: "morrow.bridge.pong.v1", protocolVersion: PROTOCOL_VERSION, generation: state.generation, sentAt: Date.now() }));
    return;
  }
  if (message?.schema === "morrow.bridge.cancel.v1") {
    handleBridgeCancellation(message);
    return;
  }
  if (message?.schema === "morrow.bridge.command.v1") {
    const requestId = typeof message.requestId === "string" ? message.requestId : null;
    if (!requestId || state.bridgeCommands.has(requestId)
      || !owner || !bridgeConnectionCurrent(owner.socket, owner.authorityGeneration)) {
      sendResult(message, false, null, problem("bridge_command_identity_refused", "Morrow refused an invalid or duplicate Bridge command identity.", false));
      return;
    }
    const active = {
      command: message,
      socket: owner.socket,
      bridgeGeneration: state.generation,
      authorityGeneration: owner.authorityGeneration,
      cancelled: false,
      effectPossible: false,
      resultSent: false,
    };
    state.bridgeCommands.set(requestId, active);
    void refreshCanvasKeepWarm().catch(() => {});
    try {
      if (!await bridgeConnectionAuthorityCurrent(owner.socket, owner.authorityGeneration)) {
        sendResult(message, false, null, problem("bridge_command_identity_refused", "Morrow refused an invalid or duplicate Bridge command identity.", false));
        return;
      }
      if (message.protocolVersion !== PROTOCOL_VERSION) {
        sendResult(message, false, null, problem("bridge_protocol_version_unsupported", "Morrow refused an unsupported Bridge protocol version.", false));
        return;
      }
      if (await bridgeCommandCancelled(message)) return;
      if (message.kind === "edit_policy_set") await handleEditPolicySet(message);
      else if (message.kind === "edit_policy_options_get") await handleEditPolicyOptionsGet(message);
      else if (message.kind === "ui_state") await handleUiState(message);
      else if (message.kind === "private_chat_exchange") await handlePrivateChatExchange(message);
      else if (message.kind === "bridge_maintenance") await handleBridgeMaintenance(message);
      else if (message.kind === "binding_recover") await handleBindingRecover(message);
      else if (message.kind === "restore_preimage_get") await handleRestorePreimageGet(message);
      else if (message.kind === "image_ocr") await handleImageOcr(message);
      else if (message.kind === "image_scrub") await handleImageScrub(message);
      else await handleCommand(message);
    } finally {
      if (state.bridgeCommands.get(requestId) === active) state.bridgeCommands.delete(requestId);
      void refreshCanvasKeepWarm().catch(() => {});
      void maybeReloadForDeferredUpdate();
    }
  }
}

/**
 * Pairs this Bridge with the Morrow on this computer, in the one step the person started with
 * Pair Morrow. Morrow hands out its token only to a Bridge that signs the pairing with the
 * secret in the Bridge folder Morrow set up, so a request made over HTTP alone pairs nothing.
 */
async function requestPairing() {
  const authorityGeneration = state.courseDataAuthorityGeneration;
  await requireCourseDataAuthority(authorityGeneration);
  const pairingGeneration = crypto.randomUUID();
  await queueStorageMutation(async () => {
    const prior = await chrome.storage.local.get(PAIRING_AUTHORITY_KEY);
    await setCourseDataBoundFields(chrome.storage.local, {
      [PAIRING_AUTHORITY_KEY]: pairingAuthority(pairingGeneration, "requesting"),
    }, prior, authorityGeneration);
  });
  const answer = async (received, signal) => received.ok || received.status === 403 || received.status === 409
    ? await boundedPairingJson(received, signal)
    : null;
  try {
    const api = await catalog();
    await requireCourseDataAuthority(authorityGeneration);
    const requested = await fetchPairing(httpUrl("/pair"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ extensionId: chrome.runtime.id, catalogDigest: api.catalogDigest, ...bridgeHandshakeVersions() }),
    }, answer);
    if (!requested.response.ok) throw new Error(pairingRefusal(requested.response, requested.body));
    const offer = pairingOffer(requested.body);
    if (!offer) throw new Error("bridge_pairing_response_invalid");
    let signed;
    try {
      signed = await bridgePairingProof(offer);
    } catch {
      throw new Error("bridge_pairing_folder_unconfirmed");
    }
    await requireCourseDataAuthority(authorityGeneration);
    const confirmed = await fetchPairing(offer.confirmUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(signed),
    }, answer);
    if (!confirmed.response.ok) throw new Error(pairingRefusal(confirmed.response, confirmed.body));
    const result = pairingResult(confirmed.body);
    if (!result) throw new Error("bridge_pairing_response_invalid");
    if (!await settlePairing(pairingGeneration, "approved", { token: result.token }, authorityGeneration)) {
      throw new Error("bridge_pairing_superseded");
    }
  } catch (error) {
    await settlePairing(pairingGeneration, "refused", {}, authorityGeneration).catch(() => false);
    throw error;
  }
  state.authenticationProblem = null;
  await connectBridge();
  return { paired: true };
}

function permissionPattern(value) {
  const url = new URL(value);
  return `${url.protocol}//${url.hostname}/*`;
}

async function permissionOrigins(tabId, tabUrl) {
  const origins = new Set([permissionPattern(tabUrl)]);
  const frames = await chrome.webNavigation.getAllFrames({ tabId }).catch(() => []);
  for (const origin of itemBankPermissionOrigins(frames, new URL(tabUrl).origin)) origins.add(origin);
  return [...origins];
}

async function preparedCourseConnection(intentId, { addedOrigins, popupConfirmed = false } = {}) {
  const stored = await chrome.storage.local.get([COURSE_CONNECTION_INTENT_KEY, COURSE_CONNECTION_AUTHORITY_KEY]);
  const intent = stored[COURSE_CONNECTION_INTENT_KEY];
  const tab = await chrome.tabs.get(intent?.tabId).catch(() => null);
  if (!courseConnectionAuthorityMatches(stored[COURSE_CONNECTION_AUTHORITY_KEY], intent)
    || !validCourseConnectionIntent(intent, Date.now(), COURSE_CONNECTION_INTENT_TTL_MS)
    || !canCompleteCourseConnectionIntent(intent, { intentId, tabId: tab?.id, url: tab?.url, permissionOrigins: intent?.origins || [], addedOrigins, popupConfirmed, ttlMs: COURSE_CONNECTION_INTENT_TTL_MS })) return null;
  if (!await chrome.permissions.contains({ origins: intent.origins })) return null;
  return intent;
}

async function prepareCourseConnection(requestedTabId) {
  const courseDataGeneration = state.courseDataAuthorityGeneration;
  if (!await courseDataAuthorityCurrent(courseDataGeneration)) throw new Error("course_data_consent_required");
  const tab = Number.isInteger(requestedTabId)
    ? await chrome.tabs.get(requestedTabId).catch(() => null)
    : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  const url = normalizeCourseConnectionUrl(tab?.url);
  if (!tab?.id || !url) throw new Error("course_tab_missing");
  const origins = await permissionOrigins(tab.id, tab.url);
  const preGrantedOrigins = [];
  for (const origin of origins) {
    if (await chrome.permissions.contains({ origins: [origin] })) preGrantedOrigins.push(origin);
  }
  return await queueStorageMutation(async () => {
    if (!await courseDataAuthorityCurrent(courseDataGeneration)) throw new Error("course_data_consent_required");
    const authority = courseConnectionAuthority("active");
    const intent = {
      id: crypto.randomUUID(), tabId: tab.id, url, origins, preGrantedOrigins,
      authorityGeneration: authority.generation, createdAt: Date.now(),
    };
    await chrome.storage.local.set({ [COURSE_CONNECTION_AUTHORITY_KEY]: authority, [COURSE_CONNECTION_INTENT_KEY]: intent });
    return intent;
  });
}

// The action popup grants activeTab access when the person opens Morrow Bridge. This read-only
// probe uses that temporary access to name Canvas or Moodle before Chrome asks for persistent site
// access. It returns only the platform name and keeps no course or account details.
async function detectActiveCoursePlatform(requestedTabId) {
  const tab = Number.isInteger(requestedTabId)
    ? await chrome.tabs.get(requestedTabId).catch(() => null)
    : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab?.id || !tab.url?.startsWith("https://")) return { provider: null };
  const [moodle] = await chrome.scripting.executeScript({
    target: { tabId: tab.id, frameIds: [0] }, world: "MAIN", func: executeMoodleInPage,
    args: [JSON.stringify({ mode: "probe" })],
  }).catch(() => []);
  if (moodle?.result?.ok === true) return { provider: "moodle" };
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, files: ["src/canvas-content.js"] });
    const probe = await chrome.tabs.sendMessage(tab.id, { type: "morrow_canvas_probe" }, { frameId: 0 });
    return { provider: probe?.ok === true ? "canvas" : null };
  } catch {
    return { provider: null };
  }
}

async function completePreparedCourseConnection({ intentId, addedOrigins, popupConfirmed = false, openCourseSelection = false } = {}) {
  const courseDataGeneration = state.courseDataAuthorityGeneration;
  if (!await courseDataAuthorityCurrent(courseDataGeneration)) throw new Error("course_data_consent_required");
  const pending = await preparedCourseConnection(intentId, { addedOrigins, popupConfirmed });
  if (!pending) return { completed: false };
  const intent = await queueStorageMutation(async () => {
    if (!await courseDataAuthorityCurrent(courseDataGeneration)) return null;
    const stored = await chrome.storage.local.get([COURSE_CONNECTION_INTENT_KEY, COURSE_CONNECTION_AUTHORITY_KEY]);
    const candidate = stored[COURSE_CONNECTION_INTENT_KEY];
    const tab = await chrome.tabs.get(candidate?.tabId).catch(() => null);
    if (!courseConnectionAuthorityMatches(stored[COURSE_CONNECTION_AUTHORITY_KEY], candidate)
      || !canClaimCourseConnectionIntent(candidate, { intentId, tabId: tab?.id, url: tab?.url, permissionOrigins: pending.origins, ttlMs: COURSE_CONNECTION_INTENT_TTL_MS })) return null;
    await chrome.storage.local.remove(COURSE_CONNECTION_INTENT_KEY);
    return candidate;
  });
  if (!intent) return { completed: false };
  let result;
  try {
    result = await connectCourseTab(intent.tabId, intent.url, intent.authorityGeneration, courseDataGeneration);
  } catch (error) {
    // Morrow connects Blackboard through the REST connection in the Morrow app, so this site can
    // never connect in Chrome and trying again cannot change that. The access the person just
    // allowed for it goes back, rather than being kept for a route Morrow refuses. Every other
    // refusal here can be tried again after the person fixes it, and keeping the access is what
    // spares them a second Chrome request.
    if (messageCode(error) === "blackboard_browser_unsupported") await releaseGrantedConnectionOrigins(intent);
    throw error;
  }
  if (openCourseSelection && result?.siteAnchorId && (await storage()).courseAccessMode !== "account") await chrome.runtime.openOptionsPage().catch(() => {});
  return result;
}

/** Gives back the site access this connection was granted, keeping whatever Morrow already had. */
async function releaseGrantedConnectionOrigins(intent) {
  const granted = (intent?.origins || []).filter((origin) => !(intent?.preGrantedOrigins || []).includes(origin));
  if (granted.length === 0) return;
  await chrome.permissions.remove({ origins: granted }).catch(() => {});
}


async function cancelPreparedCourseConnection(intentId) {
  await queueStorageMutation(async () => {
    const stored = await chrome.storage.local.get(COURSE_CONNECTION_INTENT_KEY);
    if (stored[COURSE_CONNECTION_INTENT_KEY]?.id === intentId) await chrome.storage.local.remove(COURSE_CONNECTION_INTENT_KEY);
  });
  return { cancelled: true };
}

async function connectCourseTab(requestedTabId, expectedUrl, expectedCourseConnectionGeneration = null, courseDataGeneration = state.courseDataAuthorityGeneration) {
  if (!await courseDataAuthorityCurrent(courseDataGeneration)) throw new Error("course_data_consent_required");
  const tab = Number.isInteger(requestedTabId)
    ? await chrome.tabs.get(requestedTabId).catch(() => null)
    : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab?.id || !tab.url?.startsWith("https://") || (expectedUrl && normalizeCourseConnectionUrl(tab.url) !== expectedUrl)) throw new Error("course_tab_missing");
  await wakeAnchorTab(tab.id).catch(() => undefined);
  const origins = await permissionOrigins(tab.id, tab.url);
  if (!await chrome.permissions.contains({ origins })) throw new Error("course_site_access_required");
  const [moodle] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, world: "MAIN", func: executeMoodleInPage, args: [JSON.stringify({ mode: "probe" })] });
  let profile = moodle?.result?.ok === true ? moodle.result.profile : null;
  if (!profile) {
    if (/^\/(?:ultra|webapps)(?:\/|$)/.test(new URL(tab.url).pathname)) throw new Error("blackboard_browser_unsupported");
    await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, files: ["src/canvas-content.js"] });
    const probe = await chrome.tabs.sendMessage(tab.id, { type: "morrow_canvas_probe" }, { frameId: 0 });
    if (!probe?.ok) throw new Error("course_sign_in_required");
    profile = { ...probe.profile, provider: "canvas", principalId: probe.profile.id };
  }
  const digest = await sha256(`${profile.provider}\0${profile.siteUrl || profile.origin}\0${profile.principalId}`);
  const siteVersion = profile.provider === "moodle" ? moodleSiteVersion(moodle?.result?.release) : null;
  const anchorBase = {
    provider: profile.provider,
    origin: profile.origin,
    ...(profile.siteUrl ? { siteUrl: profile.siteUrl } : {}),
    principalFingerprint: digest,
    runtimeVerified: true,
    lastSeenAt: Date.now(),
    principalId: profile.principalId,
    tabId: tab.id,
    ...(siteVersion ? { moodleVersion: siteVersion } : {}),
  };
  const api = await catalog();
  let replacedSiteAnchorIds = [];
  let replacedSiteAnchors = [];
  const anchor = await queueStorageMutation(async () => {
    if (!await courseDataAuthorityCurrent(courseDataGeneration)) throw new Error("course_data_consent_required");
    if (expectedUrl) {
      const latest = await chrome.tabs.get(tab.id).catch(() => null);
      if (normalizeCourseConnectionUrl(latest?.url) !== expectedUrl) throw new Error("course_tab_missing");
    }
    const stored = await storage();
    if (expectedCourseConnectionGeneration) {
      const savedAuthority = await chrome.storage.local.get(COURSE_CONNECTION_AUTHORITY_KEY);
      if (!validCourseConnectionAuthority(savedAuthority[COURSE_CONNECTION_AUTHORITY_KEY], "active")
        || savedAuthority[COURSE_CONNECTION_AUTHORITY_KEY].generation !== expectedCourseConnectionGeneration) {
        throw new Error("course_connection_superseded");
      }
    }
    const anchors = storedAnchors(stored.siteAnchors);
    const sameSite = [...anchors, ...(stored.bindings || [])].filter((candidate) => sameSitePrincipal(candidate, anchorBase));
    const sessionGeneration = sameSite.reduce((greatest, candidate) => (
      Math.max(greatest, Number.isInteger(candidate.sessionGeneration) ? candidate.sessionGeneration : 0)
    ), 0) + 1;
    // A disconnect forgets site history. A new nonce prevents an old reviewed binding from
    // becoming authoritative again when the same account reconnects with generation one.
    const next = { ...anchorBase, sessionGeneration, siteAnchorId: `${profile.provider}:${digest.slice(0, 20)}:g${sessionGeneration}:${crypto.randomUUID()}` };
    const replaced = (stored.bindings || []).filter((candidate) => sameSitePrincipal(candidate, next));
    const bindings = (stored.bindings || []).filter((candidate) => !sameSitePrincipal(candidate, next));
    const editPolicies = { ...storedPolicies(stored.editPolicies) };
    const editPolicyRevisions = { ...storedPolicyRevisions(stored.editPolicyRevisions) };
    for (const prior of replaced) {
      const sourceBindingId = `${next.siteAnchorId}:c${prior.courseId}`;
      const migrated = {
        ...prior,
        sourceBindingId,
        siteAnchorId: next.siteAnchorId,
        sessionGeneration,
        runtimeVerified: true,
        lastSeenAt: anchorBase.lastSeenAt,
      };
      const permission = await validEditPermission({
        permission: editPolicies[prior.sourceBindingId],
        binding: prior,
        catalogDigest: api.catalogDigest,
        operations: catalogOperations(),
      });
      const priorRevision = Math.max(
        Number.isSafeInteger(editPolicyRevisions[prior.sourceBindingId]) ? editPolicyRevisions[prior.sourceBindingId] : 0,
        Number.isSafeInteger(editPolicies[prior.sourceBindingId]?.revision) ? editPolicies[prior.sourceBindingId].revision : 0,
      );
      delete editPolicies[prior.sourceBindingId];
      delete editPolicyRevisions[prior.sourceBindingId];
      if (permission) {
        editPolicies[sourceBindingId] = await createEditPermission({
          binding: migrated,
          catalogDigest: api.catalogDigest,
          revision: permission.revision,
          enabledCategories: permission.enabledCategories,
          operations: catalogOperations(),
          expiresAt: permission.expiresAt,
        });
      }
      if (priorRevision > 0) editPolicyRevisions[sourceBindingId] = priorRevision;
      bindings.push(migrated);
    }
    const siteAnchors = [...anchors.filter((candidate) => !sameSitePrincipal(candidate, next)), next];
    const saved = await discoveries();
    const courseDiscoveries = Object.fromEntries(Object.entries(storedDiscoveries(saved.courseDiscoveries)).filter(([, receipt]) => !sameSitePrincipal(receipt, next)));
    if (!await courseDataAuthorityCurrent(courseDataGeneration)) throw new Error("course_data_consent_required");
    await chrome.storage.local.set({ bindings, siteAnchors, editPolicies, editPolicyRevisions });
    await discoveryArea().set({ courseDiscoveries });
    replacedSiteAnchors = anchors.filter((candidate) => sameSitePrincipal(candidate, next));
    replacedSiteAnchorIds = replacedSiteAnchors.map((candidate) => candidate.siteAnchorId);
    return next;
  });
  for (const siteAnchorId of replacedSiteAnchorIds) forgetSiteAnchorVerification(siteAnchorId);
  forgetSiteAnchorVerification(anchor.siteAnchorId);
  if (anchor.moodleVersion) moodleVersionCache.set(anchor.siteAnchorId, anchor.moodleVersion);
  for (const prior of replacedSiteAnchors) {
    if (prior.tabId !== anchor.tabId) await releaseAnchorTab(prior.tabId);
  }
  await holdAnchorTab(anchor.tabId);
  if ((await storage()).courseAccessMode === "account") await refreshAccountCourses();
  await publishBindings();
  return { siteAnchorId: anchor.siteAnchorId, provider: anchor.provider, origin: anchor.origin, ...(anchor.siteUrl ? { siteUrl: anchor.siteUrl } : {}), sessionGeneration: anchor.sessionGeneration };
}

/**
 * Whether the Morrow this connection reached accepted this Chrome extension and this exact list of
 * course actions. Morrow names both in its ready answer, and this compares that answer with what the
 * extension is now. Morrow checks the connector revision itself before it answers: a different
 * build is closed as bridge_version_mismatch and never reaches this point.
 */
function runtimeHealthy(connected) {
  const accepted = state.accepted;
  if (!connected || !accepted || accepted.generation !== state.generation) return false;
  return accepted.extensionId === chrome.runtime.id
    && Boolean(state.catalog?.catalogDigest)
    && accepted.catalogDigest === state.catalog.catalogDigest;
}

/**
 * The course id a learning-platform tab URL names: the segment after `/courses/` on Canvas, or the
 * `id` query value on a Moodle course page. A URL that names no course reads as an empty id.
 */
function courseIdFromTabUrl(url, provider) {
  let parsed;
  try { parsed = new URL(url); } catch { return ""; }
  if (provider === "moodle") {
    // Only the course page's `id` names a course. Every other Moodle page, including an activity
    // page at /mod/*/view.php?id=..., names its course in the `course` query value instead.
    if (/\/course\/view\.php$/.test(parsed.pathname)) {
      const id = parsed.searchParams.get("id");
      return id ? String(id) : "";
    }
    const course = parsed.searchParams.get("course");
    return course ? String(course) : "";
  }
  const match = parsed.pathname.match(/\/courses\/([^/?#]+)(?:\/|$)/);
  return match ? decodeURIComponent(match[1]) : "";
}

/**
 * F-C2: which saved course the active tab shows. The worker matches the tab's origin and course id
 * against each binding, so the popup can name the course the person is looking at rather than the
 * last one saved. It falls back to null, and the caller keeps the last binding for that case.
 */
async function activeSourceBindingId(bindings) {
  const list = Array.isArray(bindings) ? bindings : [];
  if (list.length === 0) return null;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  if (!tab?.url) return null;
  let tabOrigin;
  try { tabOrigin = new URL(tab.url).origin; } catch { return null; }
  const match = list.find((binding) => {
    if (!binding?.sourceBindingId || binding.origin !== tabOrigin) return false;
    const tabCourseId = courseIdFromTabUrl(tab.url, binding.provider);
    return tabCourseId !== "" && String(binding.courseId) === tabCourseId;
  });
  return match?.sourceBindingId || null;
}

async function status() {
  const authorityGeneration = state.courseDataAuthorityGeneration;
  if (!await courseDataAuthorityCurrent(authorityGeneration)) return { consentRequired: true };
  const stored = await storage();
  const bindings = await publicBindings();
  const siteAnchors = await publicSiteAnchors(stored);
  if (!await courseDataAuthorityCurrent(authorityGeneration)) return { consentRequired: true };
  // publicBindings leaves out the site anchor, because Morrow never receives it. This extension's
  // own pages need it to reopen a closed course on its own site.
  const siteAnchorIds = new Map(((await storage()).bindings || []).map((binding) => [binding.sourceBindingId, binding.siteAnchorId]));
  const connected = state.socket?.readyState === WebSocket.OPEN && state.generation > 0;
  const completedBinding = bindings.find((binding) => binding.runtimeVerified && binding.firstReadCompleted);
  const firstCourseRead = completedBinding && firstCourseReadMatchesBinding(stored.firstCourseRead, completedBinding)
    ? stored.firstCourseRead
    : null;
  return {
    consentRequired: false,
    courseAccessMode: stored.courseAccessMode === "account" || stored.accountCourseDiscovery ? "account" : "selected",
    accountCoursesLoading: Boolean(stored.accountCourseDiscovery),
    discoveredCourseCount: stored.accountCourseDiscovery?.bindings?.length || 0,
    paired: Boolean(stored.token),
    connecting: state.socket?.readyState === WebSocket.CONNECTING || (state.socket?.readyState === WebSocket.OPEN && state.generation === 0),
    authenticationFailed: Boolean(state.authenticationProblem),
    versionMismatch: !connected && state.versionMismatch === true,
    extensionVersion: extensionVersion(),
    updatePending: state.updatePending === true,
    connected,
    otherProfileOwnsConnection: !connected && state.ownership === "other_profile",
    runtimeHealthy: runtimeHealthy(connected),
    firstCourseRead,
    anchorCount: siteAnchors.length,
    siteAnchors,
    bindingCount: bindings.length,
    activeSourceBindingId: await activeSourceBindingId(bindings),
    reviews: connected ? state.reviews : [],
    unresolved: connected ? state.unresolved : [],
    bindings: bindings.map((binding) => ({ sourceBindingId: binding.sourceBindingId, siteAnchorId: siteAnchorIds.get(binding.sourceBindingId), provider: binding.provider, origin: binding.origin, siteUrl: binding.siteUrl, courseId: binding.courseId, courseName: binding.courseName, runtimeVerified: binding.runtimeVerified, ...(binding.firstReadCompleted ? { firstReadCompleted: true } : {}), lastSeenAt: binding.lastSeenAt })),
  };
}

async function acceptCourseDataConsent() {
  await chrome.storage.local.set({ [COURSE_DATA_CONSENT_KEY]: COURSE_DATA_CONSENT_VALUE });
  await connectBridge();
  return { accepted: true };
}

/**
 * One-tap consent withdrawal from Plan and Edit settings. Disconnects
 * first (tokens, bindings, policies, permissions), then removes the
 * agreement: the storage listener tears down the live connection and
 * every surface returns to the consent gate. Idempotent: withdrawing
 * twice, or with nothing to withdraw, still answers withdrawn.
 */
async function withdrawCourseDataConsent() {
  await disconnectConnector();
  await chrome.storage.local.remove(COURSE_DATA_CONSENT_KEY);
  return { withdrawn: true };
}

async function openSetupGuide() {
  await chrome.tabs.create({ url: chrome.runtime.getURL(SETUP_GUIDE_PATH) });
  return { opened: true };
}

/** Resolves once `tabId` reports a completed load, or after `timeoutMs` either way. */
function awaitTabLoad(tabId, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (loaded) => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve(loaded);
    };
    const listener = (updatedTabId, change) => {
      if (updatedTabId === tabId && change.status === "complete") finish(true);
    };
    chrome.tabs.onUpdated.addListener(listener);
    const timer = setTimeout(() => finish(false), timeoutMs);
  });
}

/**
 * Opens the saved Canvas or Moodle site for a course tab that is not open, D1a: no consent step,
 * because the person already connected the course and allowed the site. The address always comes
 * from the stored anchor and binding, never from the page message, so a page cannot send the Bridge
 * to an address of its choosing.
 */
async function openPlatform(siteAnchorId, sourceBindingId, { lease = null } = {}) {
  const stored = await storage();
  const anchor = storedAnchors(stored.siteAnchors).find((entry) => entry.siteAnchorId === siteAnchorId);
  if (!anchor) throw new Error("platform_open_anchor_missing");
  const binding = sourceBindingId ? (stored.bindings || []).find((entry) => entry.sourceBindingId === sourceBindingId) : null;
  // A named course opens only on its own site. Another site's root would leave that course closed.
  if (sourceBindingId && binding?.siteAnchorId !== siteAnchorId) throw new Error("platform_open_anchor_missing");
  const url = anchor.provider === "moodle"
    ? (binding ? `${anchor.siteUrl}course/view.php?id=${binding.courseId}` : anchor.siteUrl)
    : (binding ? `${anchor.origin}/courses/${binding.courseId}` : `${anchor.origin}/`);
  const tab = await chrome.tabs.create({ url, active: false });
  await awaitTabLoad(tab.id, OPEN_PLATFORM_LOAD_TIMEOUT_MS);
  // canvasTabChanged (F4) does not publish for this tab: it does not yet belong to a connection.
  // publishBindings runs siteAnchorMatches for every anchor, which calls reattachSiteAnchor (F3) and
  // finds the tab just opened.
  await publishBindings({ lease });
  const verified = await siteAnchorMatches(anchor, { fresh: true, lease });
  if (!verified) await chrome.tabs.update(tab.id, { active: true }).catch(() => undefined);
  return { opened: true, verified };
}

// A Canvas 401 on a read, or on the profile pre-check before a write (which reports sent:false),
// usually means the session ended while the school's sign-in cookie is still valid. Opening Canvas
// in the teacher's own Chrome then signs in again with no typing. The wait is bounded and polls the
// tab, because awaitTabLoad's first complete is the identity provider's page, not Canvas.
const SILENT_RE_SIGN_IN_TIMEOUT_MS = 15_000;
const SILENT_RE_SIGN_IN_POLL_MS = 250;

/**
 * One silent re-sign-in per site anchor at a time. Bridge commands run concurrently, so a batch of
 * reads that meets one ended session would otherwise open one background tab each, one SAML request
 * each. Later callers await the first caller's promise, then refresh and retry their own command.
 * The entry keeps the tab id after the promise settles, so a later failure on the same anchor
 * reuses the open tab instead of opening another, and drops it once the tab is gone.
 */
const silentReSignInFlights = new Map();

/** Only a read, or a write stopped before it was sent, may be retried without risking a second change. */
function silentReSignInEligible(command, result) {
  if (result?.error !== "canvas_session_expired") return false;
  if (command?.kind === "invoke_read") return true;
  return result?.sent === false;
}

/** True once the tab has landed back on the site outside every `/login` and `/saml` stop. */
function canvasOriginLanding(url, origin) {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== origin) return false;
    return !/^\/(?:login|saml)(?:\/|$)/i.test(parsed.pathname);
  } catch { return false; }
}

async function waitForSilentCanvasSignIn(tabId, anchor, timeoutMs = SILENT_RE_SIGN_IN_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return false;
    if (canvasOriginLanding(tab.url, anchor.origin)) {
      const profile = await canvasTabProfile(tabId, anchor.origin).catch(() => null);
      // A live profile for another account can never become this anchor's session here, so stop
      // now instead of polling the whole window for a sign-in that will not happen.
      if (profile?.id && profile.id !== anchor.principalId) return false;
      if (profile?.id === anchor.principalId) return true;
    }
    await new Promise((resolve) => setTimeout(resolve, SILENT_RE_SIGN_IN_POLL_MS));
  }
  return false;
}

/**
 * Opens the site root in a background tab, or reuses the still-open tab a prior failure recorded,
 * and waits for the school's own cookie to sign it in. On a timeout that still needs the person's
 * interactive sign-in, the tab is brought forward once (`surface`) so it is not a buried tab; its
 * id is returned so a later failure reuses it rather than opening another.
 */
async function silentCanvasReSignIn(anchor, timeoutMs = SILENT_RE_SIGN_IN_TIMEOUT_MS, { reuseTabId = null, surface = true } = {}) {
  let tab = Number.isInteger(reuseTabId) ? await chrome.tabs.get(reuseTabId).catch(() => null) : null;
  if (!Number.isInteger(tab?.id)) {
    tab = await chrome.tabs.create({ url: `${anchor.origin}/`, active: false }).catch(() => null);
  }
  if (!Number.isInteger(tab?.id)) return { signedIn: false, tabId: null, offOrigin: false };
  if (await waitForSilentCanvasSignIn(tab.id, anchor, timeoutMs)) return { signedIn: true, tabId: tab.id, offOrigin: false };
  const current = await chrome.tabs.get(tab.id).catch(() => null);
  if (!current) return { signedIn: false, tabId: null, offOrigin: false };
  const offOrigin = !canvasOriginLanding(current.url, anchor.origin);
  if (offOrigin && surface) await chrome.tabs.update(tab.id, { active: true }).catch(() => undefined);
  return { signedIn: false, tabId: tab.id, offOrigin };
}

/** Runs one silent re-sign-in behind the per-anchor flight, reusing its recorded tab and surfacing it once. */
async function runSilentReSignInFlight(flightKey, anchor, timeoutMs) {
  const flight = silentReSignInFlights.get(flightKey) || { promise: null, tabId: null, surfaced: false };
  silentReSignInFlights.set(flightKey, flight);
  const started = (async () => {
    const previousTabId = flight.tabId;
    const result = await silentCanvasReSignIn(anchor, timeoutMs, {
      reuseTabId: flight.tabId,
      surface: flight.surfaced !== true,
    }).catch(() => null);
    const nextTabId = Number.isInteger(result?.tabId) ? result.tabId : null;
    if (nextTabId !== previousTabId) flight.surfaced = false;
    if (result?.signedIn !== true && result?.offOrigin === true) flight.surfaced = true;
    // Keep the tab for a later failure only while it still needs the person's interactive sign-in.
    // A signed-in tab is closed or replaced by the recovery, so the next expiry starts a fresh one.
    flight.tabId = result?.signedIn === true ? null : nextTabId;
    return { signedIn: result?.signedIn === true, tabId: nextTabId };
  })();
  flight.promise = started;
  try {
    return await started;
  } finally {
    if (flight.promise === started) flight.promise = null;
    if (flight.promise === null && !Number.isInteger(flight.tabId)) silentReSignInFlights.delete(flightKey);
  }
}

/**
 * One silent recovery for a Canvas session that ended, when "Open Canvas or Moodle when Morrow
 * needs it" allows it: open the site root in a background tab, wait for the school's own cookie to
 * sign it in again as the same principal, then run the same operation once more. A write that may
 * have left Morrow, or a tab that stays on the sign-in provider, is never retried.
 */
async function silentReSignInRetry(command, result, binding, operation, privateAttachment, privateConversation, privateAttachments, { timeoutMs = SILENT_RE_SIGN_IN_TIMEOUT_MS, allowedTestStudentId } = {}) {
  if (operation?.provider !== "canvas" || !silentReSignInEligible(command, result)) return null;
  const stored = await storage();
  if (stored.openPlatformWhenNeeded === false) return null;
  const anchor = anchorForBinding(binding, stored.siteAnchors);
  if (!anchor || anchor.provider !== "canvas") return null;
  let originPermission;
  try { originPermission = permissionPattern(anchor.origin); } catch { return null; }
  if (!await chrome.permissions.contains({ origins: [originPermission] }).catch(() => false)) return null;
  if (await bridgeCommandCancelled(command)) return null;
  // The tab the course proved itself with before the silent tab opens: after recovery it can tell
  // whether that tab came back on the shared cookies, so the silent tab can be closed.
  const originalAnchor = { ...anchor };
  const flightKey = anchor.siteAnchorId;
  const flight = silentReSignInFlights.get(flightKey);
  const outcome = flight?.promise
    ? await flight.promise
    : await runSilentReSignInFlight(flightKey, anchor, timeoutMs);
  if (!outcome?.signedIn) return null;
  const silentTabId = Number.isInteger(outcome.tabId) ? outcome.tabId : null;
  await publishBindings();
  if (await bridgeCommandCancelled(command)) return null;
  // Cookies are per Chrome profile, not per tab, so the teacher's original tab usually recovers
  // too. When it did and the anchor did not move onto the silent tab, close the silent tab so a
  // silent recovery leaves no extra tab behind.
  if (Number.isInteger(silentTabId) && Number.isInteger(originalAnchor.tabId) && originalAnchor.tabId !== silentTabId) {
    const recovered = await siteAnchorMatches(originalAnchor, { fresh: true }).catch(() => false);
    // Do not close the tab another concurrent caller is reusing for its own in-flight recovery.
    const record = silentReSignInFlights.get(flightKey);
    const inUse = Boolean(record?.promise) && record.tabId === silentTabId;
    if (recovered && originalAnchor.tabId !== silentTabId && !inUse) {
      await chrome.tabs.remove(silentTabId).catch(() => undefined);
      if (record && record.tabId === silentTabId) record.tabId = null;
    }
  }
  // A write always re-runs the full Edit-scope check after the wait, so a change to Ask first, a
  // disconnect, or a policy revision made while the tab signed in is honored. A read keeps the
  // lighter fresh binding read.
  let refreshed;
  if (command.kind === "invoke_write") {
    const context = await commandContext(command);
    if (context.failure) return null;
    refreshed = context.binding;
  } else {
    refreshed = await bindingFor(binding.sourceBindingId, { fresh: true });
  }
  if (!refreshed?.runtimeVerified) return null;
  const retried = await executeOperation(refreshed, operation, command.arguments || {}, command.expiresAt, privateAttachment, privateConversation, privateAttachments, allowedTestStudentId);
  if (command.kind === "invoke_write") forgetSiteAnchorVerification(refreshed.siteAnchorId);
  return { binding: refreshed, result: retried };
}

/**
 * WI-1.2 (D1a): when a command's course has no open, signed-in site tab, and
 * `openPlatformWhenNeeded` allows it (default on; a missing key means on), the Bridge opens that
 * site itself, with no consent step, and reads the binding once more. It tries this once. A binding
 * that is already verified, that names no saved site (nothing to open), or whose provider does not
 * match the operation is returned as read: this retry only answers "no signed-in tab is open", not
 * a different failure. It opens a tab only when no tab for that site already matches (D1a "Never").
 */
async function bindingForCommand(command, operation, { lease = null } = {}) {
  const binding = await bindingFor(command.sourceBindingId, { fresh: command.kind === "invoke_write", lease });
  if (binding?.runtimeVerified || !binding?.siteAnchorId || binding.provider !== operation.provider) return binding;
  const stored = await storage();
  if (stored.openPlatformWhenNeeded === false) return binding;
  try {
    await openPlatform(binding.siteAnchorId, binding.sourceBindingId, { lease });
  } catch {
    return binding;
  }
  return (await bindingFor(command.sourceBindingId, { fresh: true, lease })) ?? binding;
}

async function disconnectConnector() {
  const releasedAnchors = await storage().then((stored) => storedAnchors(stored.siteAnchors)).catch(() => []);
  void chrome.alarms.clear(BRIDGE_RECONNECT_ALARM).catch(() => undefined);
  void chrome.alarms.clear(ACCOUNT_COURSE_REFRESH_ALARM).catch(() => undefined);
  abortPairingFetches();
  invalidateCourseDataAuthority();
  clearPrivateChat({ answerPending: true });
  forgetPrivateChatLabels();
  anchorVerifications.clear();
  canvasKeepWarmActive = false;
  void chrome.alarms.clear(CANVAS_KEEP_WARM_ALARM).catch(() => undefined);
  itemBankCredentials.clear();
  pendingItemBankLaunches.clear();
  clearBridgeHandshakeDeadline();
  resetBridgeReconnect();
  const socket = state.socket;
  state.socket = null;
  state.generation = 0;
  state.accepted = null;
  state.authenticationProblem = null;
  state.versionMismatch = false;
  state.ownership = null;
  state.takeoverRequested = false;
  clearBridgeReviews();
  socket?.close(1000, "user_disconnected");
  await queueStorageMutation(async () => {
    const pendingState = await chrome.storage.local.get(COURSE_CONNECTION_INTENT_KEY);
    const pendingIntent = pendingState[COURSE_CONNECTION_INTENT_KEY];
    const revokedOrigins = validCourseConnectionIntent(pendingIntent, Date.now(), COURSE_CONNECTION_INTENT_TTL_MS)
      ? pendingIntent.origins
      : [];
    // Keep only a monotonic timestamp after forgetting receipt IDs and account state. The
    // persistent mark survives a browser restart (session storage does not), including migration
    // from an older worker's receipt list. It is serialized with write receipt reservations.
    const receiptState = await discoveryArea().get(["usedEffectReceipts", "usedEffectReceiptFloorAt"]);
    const invalidation = await chrome.storage.local.get("effectReceiptInvalidatedBefore");
    const invalidatedBefore = storedUsedReceipts(receiptState.usedEffectReceipts).reduce(
      (mark, entry) => Math.max(mark, entry.at),
      Math.max(Date.now(),
        Number.isSafeInteger(receiptState.usedEffectReceiptFloorAt) ? receiptState.usedEffectReceiptFloorAt : 0,
        Number.isSafeInteger(invalidation.effectReceiptInvalidatedBefore) ? invalidation.effectReceiptInvalidatedBefore : 0),
    );
    await chrome.storage.local.set({ effectReceiptInvalidatedBefore: invalidatedBefore });
    await discoveryArea().set({ usedEffectReceiptFloorAt: invalidatedBefore });
    // The course file access opt-in goes with the connection. Every file read already re-checks the
    // Chrome permission, so this is state hygiene, not a new boundary: it keeps Settings reading off
    // after a disconnect where Chrome kept the optional HTTPS permission.
    await chrome.storage.local.set({
      token: null,
      bindings: [],
      siteAnchors: [],
      editPolicies: {},
      editPolicyRevisions: {},
      firstCourseRead: null,
      selectedCourseKeys: [],
      accountCourseDiscovery: null,
      [COURSE_FILE_STORAGE_ACCESS_KEY]: false,
      [PAIRING_AUTHORITY_KEY]: pairingAuthority(crypto.randomUUID(), "disconnected"),
      [COURSE_CONNECTION_AUTHORITY_KEY]: courseConnectionAuthority("disconnected", revokedOrigins, Date.now() + COURSE_CONNECTION_INTENT_TTL_MS),
    });
    await discoveryArea().remove(["courseDiscoveries", "usedEffectReceipts", CANVAS_LIST_CONTINUATIONS_KEY]);
    await chrome.storage.local.remove(["token", "bindings", "siteAnchors", "editPolicies", "editPolicyRevisions", "firstCourseRead", COURSE_FILE_STORAGE_ACCESS_KEY, COURSE_CONNECTION_INTENT_KEY]);
  });
  for (const anchor of releasedAnchors) await releaseAnchorTab(anchor.tabId);
  const permissions = await chrome.permissions.getAll();
  const optionalOrigins = (permissions.origins || []).filter((origin) => origin.startsWith("https://"));
  let permissionsRevoked = true;
  if (optionalOrigins.length > 0) {
    try {
      permissionsRevoked = await chrome.permissions.remove({ origins: optionalOrigins });
    } catch {
      permissionsRevoked = false;
    }
  }
  return { disconnected: true, permissionsRevoked };
}

async function handleCoursePermissionAdded(origins) {
  const saved = await chrome.storage.local.get(COURSE_CONNECTION_AUTHORITY_KEY);
  const authority = saved[COURSE_CONNECTION_AUTHORITY_KEY];
  if (validCourseConnectionAuthority(authority, "disconnected") && Date.now() <= authority.expiresAt) {
    const lateOrigins = Array.isArray(origins) ? authority.revokedOrigins.filter((origin) => origins.includes(origin)) : [];
    if (lateOrigins.length > 0) await chrome.permissions.remove({ origins: lateOrigins }).catch(() => {});
    return;
  }
  await completePreparedCourseConnection({ addedOrigins: origins, openCourseSelection: true });
}

async function handleCoursePermissionRemoved() {
  anchorVerifications.clear();
  const stored = await chrome.storage.local.get(COURSE_FILE_STORAGE_ACCESS_KEY);
  if (stored[COURSE_FILE_STORAGE_ACCESS_KEY] === true
    && !await chrome.permissions.contains({ origins: COURSE_FILE_STORAGE_ORIGINS }).catch(() => false)) {
    await chrome.storage.local.set({ [COURSE_FILE_STORAGE_ACCESS_KEY]: false });
  }
  await publishBindings();
}

async function cancelPairingAfterConsentWithdrawal() {
  await queueStorageMutation(async () => {
    const stored = await chrome.storage.local.get(PAIRING_AUTHORITY_KEY);
    if (stored[PAIRING_AUTHORITY_KEY]?.status !== "requesting") return;
    await chrome.storage.local.set({
      [PAIRING_AUTHORITY_KEY]: pairingAuthority(crypto.randomUUID(), "consent_withdrawn"),
    });
  });
}

installReviewApproval();
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "morrow_course_access_set") {
    if (!settingsSender(sender) && !pairingSender(sender)) {
      const code = "course_access_sender_refused";
      sendResponse({ ok: false, code, error: code });
      return false;
    }
    const generation = state.courseDataAuthorityGeneration;
    Promise.resolve(requireCourseDataAuthority(generation)).then(() => setCourseAccessMode(message.mode, generation))
      .then((result) => sendResponse({ ok: true, result }), (error) => {
        const code = messageCode(error);
        sendResponse({ ok: false, code, error: code });
      });
    return true;
  }
  if (message?.type === "morrow_review_approval_sign") return handleReviewApprovalMessage(message, sender, sendResponse);
  if (message?.type === "morrow_review_learner_names") return handleReviewLearnerNamesMessage(message, sender, sendResponse);
  const fromPopup = POPUP_EDIT_POLICY_MESSAGES.has(message?.type) && popupSender(sender);
  const settingsAction = message?.type === "morrow_edit_policy_status" ? (authorityGeneration) => editPolicyStatus(authorityGeneration, { includePrivateChat: !fromPopup })
    : message?.type === "morrow_edit_policy_options" ? (authorityGeneration) => editPolicyOptions(message.sourceBindingId, authorityGeneration)
      : message?.type === "morrow_edit_policy_save" ? (authorityGeneration) => saveEditPolicy(message.sourceBindingId, message.enabledCategories, authorityGeneration)
        : message?.type === "morrow_edit_policy_revoke" ? (authorityGeneration) => revokeEditPolicy(message.sourceBindingId, authorityGeneration)
          : message?.type === "morrow_course_disconnect" ? (authorityGeneration) => disconnectCourse(message.sourceBindingId, authorityGeneration)
          : message?.type === "morrow_course_discovery_start" ? (authorityGeneration) => startCourseDiscovery(message.siteAnchorId, authorityGeneration)
            : message?.type === "morrow_course_discovery_more" ? (authorityGeneration) => continueCourseDiscovery(message.siteAnchorId, message.discoveryReceiptId, authorityGeneration)
              : message?.type === "morrow_course_selection_save" ? (authorityGeneration) => saveCourseSelection(message.siteAnchorId, message.discoveryReceiptId, message.courseIds, authorityGeneration)
                : message?.type === "morrow_private_chat_send" ? () => submitPrivateChatMessage(message.sourceBindingId, message.text, message.assertedIdentifiers, message.confirmedNames)
                  : message?.type === "morrow_private_chat_preview" ? () => previewPrivateChatMessage(message.sourceBindingId, message.text, message.assertedIdentifiers, message.labelsRequired === true)
                    : message?.type === "morrow_private_chat_close" ? () => { clearPrivateChat({ answerPending: true, rememberClosed: true }); return { status: "closed" }; }
        : null;
  if (settingsAction) {
    if (!settingsSender(sender) && !fromPopup) {
      const code = /^morrow_course_(?:discovery|selection)_/.test(String(message?.type || "")) ? "course_discovery_sender_refused" : "edit_policy_sender_refused";
      sendResponse({ ok: false, code, error: code });
      return false;
    }
    const authorityGeneration = state.courseDataAuthorityGeneration;
    Promise.resolve(requireCourseDataAuthority(authorityGeneration)).then(() => settingsAction(authorityGeneration)).then((result) => sendResponse({ ok: true, result }), (error) => {
      const code = message.type === "morrow_private_chat_send" || message.type === "morrow_private_chat_preview" ? privateChatCode(error) : policyCode(error);
      sendResponse({ ok: false, code, error: code });
    });
    return true;
  }
  const run = message?.type === "morrow_course_data_consent_accept" ? acceptCourseDataConsent
    : message?.type === "morrow_course_data_consent_withdraw" ? (settingsSender(sender) ? withdrawCourseDataConsent : () => { throw new Error("bridge_consent_sender_refused"); })
    : message?.type === "morrow_pair" ? (pairingSender(sender) ? requestPairing : () => { throw new Error("bridge_pairing_sender_refused"); })
    : message?.type === "morrow_reconnect" ? (popupSender(sender) ? retrySavedBridgeConnection : () => { throw new Error("bridge_reconnect_sender_refused"); })
    : message?.type === "morrow_bridge_takeover" ? (pairingSender(sender) ? takeOverBridgeConnection : () => { throw new Error("bridge_takeover_sender_refused"); })
    : message?.type === "morrow_open_setup" ? openSetupGuide
      : message?.type === "morrow_private_chat_ask" ? requestPrivateChat
      : message?.type === "morrow_open_platform" ? () => openPlatform(message.siteAnchorId, message.sourceBindingId)
      : message?.type === "morrow_detect_course_platform" ? () => detectActiveCoursePlatform(message.tabId)
      : message?.type === "morrow_connect_course_prepare" ? () => prepareCourseConnection(message.tabId)
      : message?.type === "morrow_connect_course_complete" ? () => completePreparedCourseConnection({ intentId: message.intentId, popupConfirmed: true })
      : message?.type === "morrow_connect_course_cancel" ? () => cancelPreparedCourseConnection(message.intentId)
      : message?.type === "morrow_connect_course" ? () => connectCourseTab(message.tabId)
      : message?.type === "morrow_status" ? status
        : message?.type === "morrow_disconnect" ? disconnectConnector
        : null;
  if (!run) return false;
  if (!settingsSender(sender) && !pairingSender(sender)
    && !(message.type === "morrow_private_chat_ask" && popupSender(sender))
    && !["morrow_pair", "morrow_reconnect", "morrow_bridge_takeover"].includes(message.type)) {
    const code = "bridge_extension_page_sender_refused";
    sendResponse({ ok: false, code, error: code });
    return false;
  }
  const consentExempt = message?.type === "morrow_course_data_consent_accept"
    || message?.type === "morrow_course_data_consent_withdraw"
    || message?.type === "morrow_status"
    || message?.type === "morrow_open_setup"
    || message?.type === "morrow_disconnect";
  Promise.resolve(consentExempt ? undefined : requireCourseDataConsent()).then(run).then((result) => sendResponse({ ok: true, result }), (error) => {
    const code = messageCode(error);
    sendResponse({ ok: false, code, error: code });
  });
  return true;
});
chrome.permissions.onAdded.addListener((permissions) => { void handleCoursePermissionAdded(permissions.origins).catch(() => {}); });
chrome.permissions.onRemoved?.addListener(() => { void handleCoursePermissionRemoved().catch(() => {}); });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === BRIDGE_RECONNECT_ALARM) void connectBridge();
  if (alarm.name === ACCOUNT_COURSE_REFRESH_ALARM) void refreshAccountCourses().catch(() => {});
  if (alarm.name === BADGE_ALARM_NAME) void refreshBadge();
  if (alarm.name === CANVAS_KEEP_WARM_ALARM) void touchCanvasAnchorSessions().catch(() => {});
});
chrome.tabs.onRemoved.addListener((tabId) => {
  clearItemBankCredentialsForTab(tabId);
  void canvasTabChanged(tabId);
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url) {
    const pending = pendingItemBankLaunches.get(tabId);
    const expected = pending?.launchUrl || [...itemBankCredentials.values()].find((credential) => credential.tabId === tabId)?.launchUrl;
    if (!expected || change.url !== expected) clearItemBankCredentialsForTab(tabId);
  }
  // A same-URL reload can replace an expired Moodle session with a valid one.
  // Republish after the completed load so the runtime sees the freshly probed
  // binding even when Chrome reports no URL change.
  if (change.url || change.status === "complete") void canvasTabChanged(tabId, change);
});
chrome.webNavigation?.onCommitted?.addListener((details) => {
  if (!Number.isInteger(details?.tabId) || details.tabId < 0 || !Number.isInteger(details?.frameId) || details.frameId <= 0) return;
  itemBankCredentials.delete(itemBankCredentialKey(details.tabId, details.frameId));
});
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !Object.hasOwn(changes || {}, COURSE_DATA_CONSENT_KEY)
    || hasCourseDataConsent(changes[COURSE_DATA_CONSENT_KEY]?.newValue)) return;
  void chrome.alarms.clear(BRIDGE_RECONNECT_ALARM).catch(() => undefined);
  void chrome.alarms.clear(ACCOUNT_COURSE_REFRESH_ALARM).catch(() => undefined);
  abortPairingFetches();
  invalidateCourseDataAuthority();
  clearPrivateChat({ answerPending: true });
  anchorVerifications.clear();
  clearBridgeHandshakeDeadline();
  resetBridgeReconnect();
  const socket = state.socket;
  state.socket = null;
  state.generation = 0;
  state.accepted = null;
  clearBridgeReviews();
  socket?.close(1000, "course_data_consent_removed");
  void cancelPairingAfterConsentWithdrawal().catch(() => {});
  void chrome.runtime.sendMessage({ type: "morrow_bridge_status_changed" }).catch(() => undefined);
});
chrome.runtime.onStartup.addListener(() => { void connectBridge(); });
chrome.runtime.onInstalled.addListener((details) => {
  void connectBridge();
  if (shouldOpenSetupOnInstall(details)) void openSetupGuide().catch(() => {});
});
chrome.runtime.onUpdateAvailable?.addListener(() => { void handleStoreUpdateAvailable().catch(() => undefined); });
void connectBridge();

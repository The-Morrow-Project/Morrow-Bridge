import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  canonicalJson,
  isJsonObject,
  normalizeRequestedBy,
  sha256Json,
  sha256Text,
  type JsonObject,
  type RequestedByIdentity,
} from "@morrow/contracts";
import {
  canonicalPrivateStateFilePath,
  createExactPrivateStateFile,
  openExactPrivateSqliteDatabase,
  readExactPrivateStateFile,
} from "@morrow/gateway-core";
import {
  bindCanvasResultArguments,
  normalizeCanvasResultBinding,
  validateCanvasResultBinding,
  type CanvasBindingChild,
  type CanvasResultBinding,
} from "./canvas-result-binding.js";

export {
  CANVAS_RESULT_BINDING_KINDS,
  CANVAS_RESULT_BINDING_SCHEMA,
  CANVAS_RESULT_BINDING_ARTIFACT_SCHEMA,
  CANVAS_RESULT_BINDING_ARTIFACT_ENVELOPE_SCHEMA,
  CANVAS_RESTORE_PREIMAGE_SCHEMA,
  canvasResultBindingArtifactFromVerifiedConnector,
  decryptCanvasResultBindingArtifact,
  decryptCanvasRestorePreimage,
  encryptCanvasResultBindingArtifact,
  encryptCanvasRestorePreimage,
  normalizeCanvasRestorePreimage,
  type CanvasResultBindingKind,
  type CanvasResultBinding,
  type CanvasResultBindingArtifact,
  type CanvasResultBindingArtifactContext,
  type CanvasResultBindingArtifactEnvelope,
  type CanvasRestorePreimageArtifact,
  type CanvasRestorePreimageEntry,
} from "./canvas-result-binding.js";

export const BATCH_MODES = Object.freeze(["read_only", "stage_writes"] as const);
export type BatchMode = typeof BATCH_MODES[number];

export const BATCH_STATES = Object.freeze([
  "planned",
  "running",
  "paused",
  "completed",
  "partial",
  "failed",
  "cancelled",
  "inspection_required",
] as const);
export type BatchState = typeof BATCH_STATES[number];

export const BATCH_CHILD_STATES = Object.freeze([
  "pending",
  "running",
  "succeeded",
  "failed",
  "unknown",
  "cancelled",
] as const);
export type BatchChildState = typeof BATCH_CHILD_STATES[number];

export const MAX_BATCH_CHILDREN = 10_000;
export const MAX_BATCH_ARGUMENT_BYTES = 64 * 1024;
export const MAX_BATCH_MANIFEST_BYTES = 8 * 1024 * 1024;
export const MAX_BATCH_RESULT_BYTES = 2_000_000;
export const MAX_READ_BATCH_CONCURRENCY = 8;
export const MAX_WRITE_BATCH_CONCURRENCY = 4;

export const COURSE_SET_SOURCES = Object.freeze([
  "explicit",
  "saved_project",
  "account_search",
  "term_state_filter",
  "blueprint_associations",
  "prior_cross_course_search",
] as const);
export type CourseSetSource = typeof COURSE_SET_SOURCES[number];

export interface BatchCourseSetInput {
  readonly source: CourseSetSource;
  readonly courseIds: readonly string[];
  readonly complete: boolean;
  readonly allCoursesRequested?: boolean;
  readonly paginationComplete?: boolean;
  readonly snapshotDigest?: string;
}

export interface ResolvedBatchCourseSet {
  readonly schema: "morrow.batch-course-set.v1";
  readonly source: CourseSetSource;
  readonly courseIds: readonly string[];
  readonly complete: true;
  readonly allCoursesRequested: boolean;
  readonly paginationComplete: boolean;
  readonly snapshotDigest: string;
  readonly digest: string;
}

export interface BatchRatePolicyInput {
  readonly retryAfterMs?: number;
  readonly requestCost?: number;
  readonly rateLimitRemaining?: number;
  readonly jitterRatio?: number;
}

export interface BatchRateState {
  readonly schema: "morrow.batch-rate-state.v1";
  readonly batchId: string;
  readonly sourceId: string;
  readonly policy: Pick<BatchRatePolicyInput, "requestCost" | "rateLimitRemaining">;
  readonly notBeforeAt: string | null;
  readonly observedAt: string;
  readonly remainingDelayMs: number;
}

export interface FrozenBatchManifest {
  readonly schema: "morrow.batch-manifest.v2";
  readonly batchId: string;
  /** The assistant that asked for this group, as that assistant reported itself. */
  readonly requestedBy?: RequestedByIdentity;
  readonly operationFamily: string;
  readonly catalogDigest: string;
  readonly profileDigest: string;
  readonly planDigest: string;
  readonly courseSet: ResolvedBatchCourseSet;
  readonly approvalPreviewDigest: string;
  readonly approvalCoverageChildCount: number;
  readonly requestEstimate: number;
  readonly byteEstimate: number;
  readonly readbackSpecDigest: string;
  readonly correctionFactsDigest: string;
  readonly expiresAt: string;
  readonly ratePolicy: BatchRatePolicyInput;
  readonly forceReview?: boolean;
  readonly children: readonly {
    readonly childId: string;
    readonly ordinal: number;
    readonly courseId: string;
    readonly targetDigest: string;
    readonly planFragmentDigest: string;
    readonly sourceObservationDigest: string;
    readonly readbackSpecDigest: string;
    readonly correctionFactsDigest: string;
    readonly dependencyChildIds: readonly string[];
    readonly resultBinding?: CanvasResultBinding;
  }[];
}

export interface CreateBatchChildInput {
  readonly childId?: string;
  readonly courseId?: string;
  readonly publicToolName: string;
  readonly sourceId: string;
  readonly sourceToolName: string;
  readonly readOnly: boolean;
  readonly arguments: JsonObject;
  readonly idempotencyKey?: string;
  readonly sourceOperationId?: string;
  readonly dependencyChildIds?: readonly string[];
  readonly sourceObservationDigest?: string;
  readonly readbackSpecDigest?: string;
  readonly correctionFactsDigest?: string;
  readonly resultBinding?: CanvasResultBinding;
}

export interface CreateBatchInput {
  readonly batchId?: string;
  readonly name: string;
  readonly mode: BatchMode;
  readonly catalogDigest: string;
  readonly concurrency: number;
  readonly children: readonly CreateBatchChildInput[];
  readonly operationFamily?: string;
  readonly courseSet?: BatchCourseSetInput;
  readonly profileDigest?: string;
  readonly planDigest?: string;
  readonly approvalPreviewDigest?: string;
  readonly requestEstimate?: number;
  readonly readbackSpecDigest?: string;
  readonly correctionFactsDigest?: string;
  readonly expiresAt?: string;
  readonly ratePolicy?: BatchRatePolicyInput;
  readonly forceReview?: boolean;
  /** The assistant that asked for this group, as that assistant reported itself. */
  readonly requestedBy?: RequestedByIdentity;
}

export interface BatchRecord {
  readonly schema: "morrow.batch.v1";
  readonly batchId: string;
  readonly name: string;
  readonly mode: BatchMode;
  readonly catalogDigest: string;
  readonly manifestDigest: string;
  readonly state: BatchState;
  readonly concurrency: number;
  readonly totalChildren: number;
  readonly pendingChildren: number;
  readonly runningChildren: number;
  readonly succeededChildren: number;
  readonly failedChildren: number;
  readonly unknownChildren: number;
  readonly cancelledChildren: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly startedAt: string | null;
  readonly terminalAt: string | null;
  readonly revision: number;
  /** The assistant that asked for this group, as that assistant reported itself. */
  readonly requestedBy?: RequestedByIdentity;
  readonly forceReview?: boolean;
}

export interface BatchChildRecord {
  readonly schema: "morrow.batch-child.v1";
  readonly batchId: string;
  readonly childId: string;
  readonly ordinal: number;
  readonly publicToolName: string;
  readonly sourceId: string;
  readonly sourceToolName: string;
  readonly readOnly: boolean;
  readonly requestDigest: string;
  readonly boundRequestDigest: string | null;
  readonly hasBoundRequest: boolean;
  readonly idempotencyKey: string;
  readonly sourceOperationId: string | null;
  readonly state: BatchChildState;
  readonly attemptCount: number;
  readonly gatewayOperationId: string | null;
  readonly gatewayOperationState: string | null;
  readonly sourceResultState: string | null;
  readonly sourceTaskId: string | null;
  readonly resultDigest: string | null;
  readonly hasStoredResult: boolean;
  readonly errorDigest: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly startedAt: string | null;
  readonly terminalAt: string | null;
  readonly revision: number;
}

export interface BatchDetail {
  readonly batch: BatchRecord;
  readonly manifest: FrozenBatchManifest;
  readonly children: readonly BatchChildRecord[];
}

export interface BatchExecutionResult {
  readonly state: "succeeded" | "failed" | "unknown";
  readonly resultDigest: string;
  readonly resultPayload?: JsonObject;
  readonly ratePolicy?: BatchRatePolicyInput;
  readonly gatewayOperationId?: string;
  readonly gatewayOperationState?: string;
  readonly sourceResultState?: string;
  readonly sourceTaskId?: string;
  readonly errorDigest?: string;
}

export interface BatchExecutorInput {
  readonly batch: BatchRecord;
  readonly child: BatchChildRecord;
  readonly arguments: JsonObject;
}

export type BatchExecutor = (input: BatchExecutorInput) => Promise<BatchExecutionResult>;

export interface RunBatchWindowOptions {
  readonly maxChildren?: number;
  readonly expectedCatalogDigest: string;
  readonly expectedCourseSetDigest?: string;
  readonly expectedProfileDigest?: string;
  readonly ratePolicy?: BatchRatePolicyInput;
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly random?: () => number;
  readonly signal?: AbortSignal;
  readonly stopOnUnverified?: boolean;
}

export interface BatchWindowResult {
  readonly schema: "morrow.batch-window.v1";
  readonly batch: BatchRecord;
  readonly processed: number;
  readonly remaining: number;
  readonly children: readonly BatchChildRecord[];
  readonly effectiveConcurrency: number;
  readonly backoffMs: number;
}

export interface DurableBatchStoreOptions {
  readonly path: string;
  readonly encryptionKey: Uint8Array;
  readonly now?: () => Date;
}

interface BatchRow {
  batch_id: string;
  name: string;
  mode: BatchMode;
  catalog_digest: string;
  manifest_digest: string;
  state: BatchState;
  concurrency: number;
  total_children: number;
  pending_children: number;
  running_children: number;
  succeeded_children: number;
  failed_children: number;
  unknown_children: number;
  cancelled_children: number;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  terminal_at: string | null;
  revision: number;
  requested_by_json: string | null;
  force_review: number;
}

interface ChildRow {
  batch_id: string;
  child_id: string;
  ordinal: number;
  public_tool_name: string;
  source_id: string;
  source_tool_name: string;
  read_only: number;
  request_digest: string;
  request_ciphertext: string;
  request_iv: string;
  request_tag: string;
  bound_request_digest: string | null;
  bound_request_ciphertext: string | null;
  bound_request_iv: string | null;
  bound_request_tag: string | null;
  idempotency_key: string;
  source_operation_id: string | null;
  state: BatchChildState;
  attempt_count: number;
  gateway_operation_id: string | null;
  gateway_operation_state: string | null;
  source_result_state: string | null;
  source_task_id: string | null;
  result_digest: string | null;
  result_ciphertext: string | null;
  result_iv: string | null;
  result_tag: string | null;
  error_digest: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  terminal_at: string | null;
  revision: number;
}

interface ManifestRow {
  batch_id: string;
  manifest_digest: string;
  manifest_ciphertext: string;
  manifest_iv: string;
  manifest_tag: string;
}

interface RateStateRow {
  batch_id: string;
  source_id: string;
  policy_json: string;
  not_before_at: string | null;
  observed_at: string;
}

const SHA256 = /^[0-9a-f]{64}$/;
const NAME = /^[A-Za-z0-9_.:@-]{1,160}$/;
const TERMINAL_CHILD_STATES = new Set<BatchChildState>([
  "succeeded",
  "failed",
  "unknown",
  "cancelled",
]);
const TERMINAL_BATCH_STATES = new Set<BatchState>([
  "completed",
  "partial",
  "failed",
  "cancelled",
  "inspection_required",
]);

function exactString(value: unknown, label: string, maximum: number): string {
  if (typeof value !== "string") throw new TypeError(`${label} must be a string`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum) {
    throw new TypeError(`${label} must contain 1 to ${maximum} characters`);
  }
  return normalized;
}

function exactName(value: unknown, label: string): string {
  const normalized = exactString(value, label, 160);
  if (!NAME.test(normalized)) throw new TypeError(`${label} has an invalid format`);
  return normalized;
}

function exactDigest(value: unknown, label: string): string {
  const normalized = exactString(value, label, 64);
  if (!SHA256.test(normalized)) throw new TypeError(`${label} must be a SHA-256 digest`);
  return normalized;
}

function exactConcurrency(value: unknown, mode: BatchMode): number {
  const maximum = mode === "stage_writes" ? MAX_WRITE_BATCH_CONCURRENCY : MAX_READ_BATCH_CONCURRENCY;
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > maximum) {
    throw new TypeError(`batch concurrency must be a whole number from 1 through ${maximum}`);
  }
  return Number(value);
}

function exactNonNegativeInteger(value: unknown, label: string, maximum: number): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > maximum) {
    throw new TypeError(`${label} must be a whole number from 0 through ${maximum}`);
  }
  return Number(value);
}

function exactNonNegativeNumber(value: unknown, label: string, maximum: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > maximum) {
    throw new TypeError(`${label} must be a number from 0 through ${maximum}`);
  }
  return value;
}

function exactIsoInstant(value: unknown, label: string): string {
  const text = exactString(value, label, 80);
  if (!Number.isFinite(Date.parse(text))) throw new TypeError(`${label} must be an ISO instant`);
  return new Date(text).toISOString();
}

function resolvedCourseId(value: unknown, label: string): string {
  return exactName(value, label);
}

function exactRatePolicy(value: BatchRatePolicyInput | undefined): BatchRatePolicyInput {
  if (!value) return {};
  const retryAfterMs = value.retryAfterMs === undefined
    ? undefined
    : exactNonNegativeInteger(value.retryAfterMs, "retry after milliseconds", 300_000);
  const requestCost = value.requestCost === undefined
    ? undefined
    : exactNonNegativeNumber(value.requestCost, "request cost", 1_000_000);
  const rateLimitRemaining = value.rateLimitRemaining === undefined
    ? undefined
    : exactNonNegativeNumber(value.rateLimitRemaining, "rate limit remaining", 1_000_000);
  const jitterRatio = value.jitterRatio === undefined
    ? undefined
    : Number(value.jitterRatio);
  if (jitterRatio !== undefined && (!Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 1)) {
    throw new TypeError("jitter ratio must be a number from 0 through 1");
  }
  return {
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    ...(requestCost === undefined ? {} : { requestCost }),
    ...(rateLimitRemaining === undefined ? {} : { rateLimitRemaining }),
    ...(jitterRatio === undefined ? {} : { jitterRatio }),
  };
}

export function resolveBatchCourseSet(input: BatchCourseSetInput): ResolvedBatchCourseSet {
  if (!COURSE_SET_SOURCES.includes(input.source)) throw new TypeError("course set source is invalid");
  if (!Array.isArray(input.courseIds) || input.courseIds.length < 1) {
    throw new TypeError("course set must contain at least one course id");
  }
  const courseIds = input.courseIds.map((courseId) => resolvedCourseId(courseId, "course id"));
  if (new Set(courseIds).size !== courseIds.length) throw new TypeError("course set ids must be unique");
  const allCoursesRequested = input.allCoursesRequested === true;
  const paginationComplete = input.paginationComplete === true || input.source === "explicit";
  if (!input.complete || (allCoursesRequested && !paginationComplete)) {
    throw new Error("incomplete course discovery cannot become an all-courses batch");
  }
  const snapshotDigest = input.snapshotDigest
    ? exactDigest(input.snapshotDigest, "course set snapshot digest")
    : sha256Json({ source: input.source, courseIds });
  const digest = sha256Json({ source: input.source, courseIds, snapshotDigest, allCoursesRequested, paginationComplete });
  return {
    schema: "morrow.batch-course-set.v1",
    source: input.source,
    courseIds,
    complete: true,
    allCoursesRequested,
    paginationComplete,
    snapshotDigest,
    digest,
  };
}

function exactKey(value: Uint8Array): Buffer {
  const key = Buffer.from(value);
  if (key.length !== 32) throw new TypeError("batch encryption key must contain exactly 32 bytes");
  return key;
}

function childId(value: string | undefined, ordinal: number): string {
  const resolved = value ? exactName(value, "child id") : `child:${String(ordinal).padStart(6, "0")}`;
  return resolved;
}

function parsedRequestedBy(value: string | null): RequestedByIdentity | undefined {
  if (!value) return undefined;
  try {
    return normalizeRequestedBy(JSON.parse(value) as unknown);
  } catch {
    return undefined;
  }
}

function batchRecord(row: BatchRow): BatchRecord {
  const requestedBy = parsedRequestedBy(row.requested_by_json);
  return {
    schema: "morrow.batch.v1",
    batchId: row.batch_id,
    name: row.name,
    mode: row.mode,
    catalogDigest: row.catalog_digest,
    manifestDigest: row.manifest_digest,
    state: row.state,
    concurrency: row.concurrency,
    totalChildren: row.total_children,
    pendingChildren: row.pending_children,
    runningChildren: row.running_children,
    succeededChildren: row.succeeded_children,
    failedChildren: row.failed_children,
    unknownChildren: row.unknown_children,
    cancelledChildren: row.cancelled_children,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    terminalAt: row.terminal_at,
    revision: row.revision,
    ...(requestedBy ? { requestedBy } : {}),
    ...(row.force_review === 1 ? { forceReview: true } : {}),
  };
}

function childRecord(row: ChildRow): BatchChildRecord {
  return {
    schema: "morrow.batch-child.v1",
    batchId: row.batch_id,
    childId: row.child_id,
    ordinal: row.ordinal,
    publicToolName: row.public_tool_name,
    sourceId: row.source_id,
    sourceToolName: row.source_tool_name,
    readOnly: row.read_only === 1,
    requestDigest: row.request_digest,
    boundRequestDigest: row.bound_request_digest,
    hasBoundRequest: hasBoundRequest(row),
    idempotencyKey: row.idempotency_key,
    sourceOperationId: row.source_operation_id,
    state: row.state,
    attemptCount: row.attempt_count,
    gatewayOperationId: row.gateway_operation_id,
    gatewayOperationState: row.gateway_operation_state,
    sourceResultState: row.source_result_state,
    sourceTaskId: row.source_task_id,
    resultDigest: row.result_digest,
    hasStoredResult: hasStoredResult(row),
    errorDigest: row.error_digest,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    terminalAt: row.terminal_at,
    revision: row.revision,
  };
}

function encryptedRequest(
  key: Buffer,
  batchId: string,
  childIdValue: string,
  requestDigest: string,
  value: JsonObject,
): { ciphertext: string; iv: string; tag: string } {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${batchId}\0${childIdValue}\0${requestDigest}`, "utf8"));
  const plaintext = Buffer.from(canonicalJson(value), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64url"),
    iv: iv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
  };
}

function decryptedRequest(key: Buffer, row: ChildRow): JsonObject {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(row.request_iv, "base64url"),
  );
  decipher.setAAD(Buffer.from(`${row.batch_id}\0${row.child_id}\0${row.request_digest}`, "utf8"));
  decipher.setAuthTag(Buffer.from(row.request_tag, "base64url"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(row.request_ciphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
  const parsed = JSON.parse(plaintext) as unknown;
  if (!isJsonObject(parsed) || sha256Json(parsed) !== row.request_digest) {
    throw new Error("batch child request failed authenticated readback");
  }
  return parsed;
}

function hasBoundRequest(row: ChildRow): boolean {
  const values = [
    row.bound_request_digest,
    row.bound_request_ciphertext,
    row.bound_request_iv,
    row.bound_request_tag,
  ];
  if (values.every((value) => value === null)) return false;
  if (values.every((value) => typeof value === "string" && value.length > 0)) return true;
  throw new Error("batch child bound request is incomplete");
}

function encryptedBoundRequest(
  key: Buffer,
  batchId: string,
  childIdValue: string,
  requestDigest: string,
  value: JsonObject,
): { ciphertext: string; iv: string; tag: string } {
  const plaintext = Buffer.from(canonicalJson(value), "utf8");
  if (plaintext.length > MAX_BATCH_ARGUMENT_BYTES) {
    throw new RangeError(`batch child bound request exceeds ${MAX_BATCH_ARGUMENT_BYTES} bytes`);
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${batchId}\0${childIdValue}\0bound-request\0${requestDigest}`, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64url"),
    iv: iv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
  };
}

function decryptedBoundRequest(key: Buffer, row: ChildRow): JsonObject | null {
  if (!hasBoundRequest(row)) return null;
  const digest = row.bound_request_digest!;
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(row.bound_request_iv!, "base64url"),
  );
  decipher.setAAD(Buffer.from(`${row.batch_id}\0${row.child_id}\0bound-request\0${digest}`, "utf8"));
  decipher.setAuthTag(Buffer.from(row.bound_request_tag!, "base64url"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(row.bound_request_ciphertext!, "base64url")),
    decipher.final(),
  ]).toString("utf8");
  const parsed = JSON.parse(plaintext) as unknown;
  if (!isJsonObject(parsed) || sha256Json(parsed) !== digest) {
    throw new Error("batch child bound request failed authenticated readback");
  }
  return parsed;
}

function hasStoredResult(row: ChildRow): boolean {
  const values = [row.result_ciphertext, row.result_iv, row.result_tag];
  if (values.every((value) => value === null)) return false;
  if (values.every((value) => typeof value === "string" && value.length > 0)) return true;
  throw new Error("batch child result payload is incomplete");
}

function encryptedResult(
  key: Buffer,
  batchId: string,
  childIdValue: string,
  resultDigest: string,
  value: JsonObject,
): { ciphertext: string; iv: string; tag: string } {
  const plaintext = Buffer.from(canonicalJson(value), "utf8");
  if (plaintext.length > MAX_BATCH_RESULT_BYTES) {
    throw new RangeError(`batch child result exceeds ${MAX_BATCH_RESULT_BYTES} bytes`);
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${batchId}\0${childIdValue}\0result\0${resultDigest}`, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64url"),
    iv: iv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
  };
}

function decryptedResult(key: Buffer, row: ChildRow): JsonObject | null {
  if (!hasStoredResult(row)) return null;
  if (!row.result_digest) throw new Error("batch child result payload has no digest");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(row.result_iv!, "base64url"),
  );
  decipher.setAAD(Buffer.from(`${row.batch_id}\0${row.child_id}\0result\0${row.result_digest}`, "utf8"));
  decipher.setAuthTag(Buffer.from(row.result_tag!, "base64url"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(row.result_ciphertext!, "base64url")),
    decipher.final(),
  ]).toString("utf8");
  const parsed = JSON.parse(plaintext) as unknown;
  if (!isJsonObject(parsed) || sha256Json(parsed) !== row.result_digest) {
    throw new Error("batch child result failed authenticated readback");
  }
  return parsed;
}

function encryptedManifest(
  key: Buffer,
  batchId: string,
  manifestDigest: string,
  manifest: FrozenBatchManifest,
): { ciphertext: string; iv: string; tag: string } {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${batchId}\0manifest\0${manifestDigest}`, "utf8"));
  const plaintext = Buffer.from(canonicalJson(manifest), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64url"),
    iv: iv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
  };
}

function decryptedManifest(key: Buffer, row: ManifestRow): FrozenBatchManifest {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(row.manifest_iv, "base64url"));
  decipher.setAAD(Buffer.from(`${row.batch_id}\0manifest\0${row.manifest_digest}`, "utf8"));
  decipher.setAuthTag(Buffer.from(row.manifest_tag, "base64url"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(row.manifest_ciphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
  const parsed = JSON.parse(plaintext) as unknown;
  if (!isJsonObject(parsed) || sha256Json(parsed) !== row.manifest_digest) {
    throw new Error("batch manifest failed authenticated readback");
  }
  return parsed as unknown as FrozenBatchManifest;
}

const MAX_BATCH_KEY_FILE_BYTES = 128;
const BATCH_KEY_TEXT = /^[A-Za-z0-9_-]{43}\n?$/u;

function parseBatchEncryptionKey(bytes: Buffer): Buffer {
  const text = bytes.toString("utf8");
  if (!BATCH_KEY_TEXT.test(text)) throw new Error("batch state key has an invalid encoding");
  const encoded = text.endsWith("\n") ? text.slice(0, -1) : text;
  const key = Buffer.from(encoded, "base64url");
  if (key.length !== 32 || key.toString("base64url") !== encoded) {
    throw new Error("batch state key has an invalid length");
  }
  return key;
}

/** Loads or durably creates the exact private key that encrypts saved batch manifests. */
export function loadOrCreateBatchEncryptionKey(pathValue: string): Uint8Array {
  const options = { label: "batch state key", minBytes: 43, maxBytes: MAX_BATCH_KEY_FILE_BYTES } as const;
  const path = canonicalPrivateStateFilePath(pathValue, options.label);
  const existing = readExactPrivateStateFile(path, options);
  if (existing) return parseBatchEncryptionKey(existing);
  const key = randomBytes(32);
  const content = Buffer.from(`${key.toString("base64url")}\n`, "utf8");
  if (createExactPrivateStateFile(path, content, options)) return key;
  const raced = readExactPrivateStateFile(path, options);
  if (!raced) throw new Error("batch state key disappeared during creation");
  return parseBatchEncryptionKey(raced);
}

export class DurableBatchStore {
  readonly path: string;
  private readonly database: DatabaseSync;
  private readonly key: Buffer;
  private readonly now: () => Date;
  private closed = false;
  private readonly selectBatch: StatementSync;
  private readonly selectChild: StatementSync;
  private readonly selectManifest: StatementSync;

  constructor(options: DurableBatchStoreOptions) {
    const key = exactKey(options.encryptionKey);
    const opened = openExactPrivateSqliteDatabase(options.path, "Morrow batch database", {
      enableForeignKeyConstraints: true,
      enableDoubleQuotedStringLiterals: false,
    });
    this.path = opened.path;
    this.key = key;
    this.now = options.now ?? (() => new Date());
    this.database = opened.database;
    this.database.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = FULL;
      PRAGMA foreign_keys = ON;
      ${this.path === ":memory:" ? "" : "PRAGMA journal_mode = WAL;"}
      CREATE TABLE IF NOT EXISTS gateway_batches (
        batch_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        mode TEXT NOT NULL CHECK(mode IN ('read_only','stage_writes')),
        catalog_digest TEXT NOT NULL,
        manifest_digest TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('planned','running','paused','completed','partial','failed','cancelled','inspection_required')),
        concurrency INTEGER NOT NULL CHECK(concurrency BETWEEN 1 AND 16),
        total_children INTEGER NOT NULL,
        pending_children INTEGER NOT NULL,
        running_children INTEGER NOT NULL,
        succeeded_children INTEGER NOT NULL,
        failed_children INTEGER NOT NULL,
        unknown_children INTEGER NOT NULL,
        cancelled_children INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        terminal_at TEXT,
        revision INTEGER NOT NULL CHECK(revision >= 1),
        requested_by_json TEXT,
        force_review INTEGER NOT NULL DEFAULT 0 CHECK(force_review IN (0,1))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS gateway_batch_children (
        batch_id TEXT NOT NULL REFERENCES gateway_batches(batch_id) ON DELETE CASCADE,
        child_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        public_tool_name TEXT NOT NULL,
        source_id TEXT NOT NULL,
        source_tool_name TEXT NOT NULL,
        read_only INTEGER NOT NULL CHECK(read_only IN (0,1)),
        request_digest TEXT NOT NULL,
        request_ciphertext TEXT NOT NULL,
        request_iv TEXT NOT NULL,
        request_tag TEXT NOT NULL,
        bound_request_digest TEXT,
        bound_request_ciphertext TEXT,
        bound_request_iv TEXT,
        bound_request_tag TEXT,
        idempotency_key TEXT NOT NULL,
        source_operation_id TEXT,
        state TEXT NOT NULL CHECK(state IN ('pending','running','succeeded','failed','unknown','cancelled')),
        attempt_count INTEGER NOT NULL,
        gateway_operation_id TEXT,
        gateway_operation_state TEXT,
        source_result_state TEXT,
        source_task_id TEXT,
        result_digest TEXT,
        result_ciphertext TEXT,
        result_iv TEXT,
        result_tag TEXT,
        error_digest TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        terminal_at TEXT,
        revision INTEGER NOT NULL CHECK(revision >= 1),
        PRIMARY KEY(batch_id, child_id),
        UNIQUE(batch_id, ordinal),
        UNIQUE(batch_id, idempotency_key)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS gateway_batch_children_state
        ON gateway_batch_children(batch_id, state, ordinal);
      CREATE TABLE IF NOT EXISTS gateway_batch_manifests (
        batch_id TEXT PRIMARY KEY REFERENCES gateway_batches(batch_id) ON DELETE CASCADE,
        manifest_digest TEXT NOT NULL,
        manifest_ciphertext TEXT NOT NULL,
        manifest_iv TEXT NOT NULL,
        manifest_tag TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS gateway_batch_rate_state (
        batch_id TEXT NOT NULL REFERENCES gateway_batches(batch_id) ON DELETE CASCADE,
        source_id TEXT NOT NULL,
        policy_json TEXT NOT NULL,
        not_before_at TEXT,
        observed_at TEXT NOT NULL,
        PRIMARY KEY(batch_id, source_id)
      ) STRICT;
    `);
    const batchColumns = new Set((this.database.prepare("PRAGMA table_info(gateway_batches)").all() as { name: string }[]).map((column) => column.name));
    if (!batchColumns.has("requested_by_json")) {
      this.database.exec("ALTER TABLE gateway_batches ADD COLUMN requested_by_json TEXT");
    }
    if (!batchColumns.has("force_review")) {
      this.database.exec("ALTER TABLE gateway_batches ADD COLUMN force_review INTEGER NOT NULL DEFAULT 0 CHECK(force_review IN (0,1))");
    }
    const childColumns = new Set((this.database.prepare("PRAGMA table_info(gateway_batch_children)").all() as { name: string }[]).map((column) => column.name));
    for (const column of [
      "result_ciphertext",
      "result_iv",
      "result_tag",
      "bound_request_digest",
      "bound_request_ciphertext",
      "bound_request_iv",
      "bound_request_tag",
    ]) {
      if (!childColumns.has(column)) {
        this.database.exec(`ALTER TABLE gateway_batch_children ADD COLUMN ${column} TEXT`);
      }
    }
    this.selectBatch = this.database.prepare("SELECT * FROM gateway_batches WHERE batch_id=?");
    this.selectChild = this.database.prepare(
      "SELECT * FROM gateway_batch_children WHERE batch_id=? AND child_id=?",
    );
    this.selectManifest = this.database.prepare(
      "SELECT * FROM gateway_batch_manifests WHERE batch_id=?",
    );
    this.recoverRunningChildren();
  }

  private instant(): string {
    return this.now().toISOString();
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("batch store is closed");
  }

  private transaction<T>(body: () => T): T {
    this.assertOpen();
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const value = body();
      this.database.exec("COMMIT");
      return value;
    } catch (error) {
      try { this.database.exec("ROLLBACK"); } catch { /* preserve original error */ }
      throw error;
    }
  }

  private recoverRunningChildren(): void {
    const now = this.instant();
    this.transaction(() => {
      const batches = this.database.prepare(`
        SELECT DISTINCT batch_id FROM gateway_batch_children WHERE state='running'
      `).all() as { batch_id: string }[];
      this.database.prepare(`
        UPDATE gateway_batch_children
        SET state='unknown', gateway_operation_state=COALESCE(gateway_operation_state, 'process_restart'),
            error_digest=?, updated_at=?, terminal_at=?, revision=revision+1
        WHERE state='running'
      `).run(sha256Text("process_restart_during_batch_child"), now, now);
      for (const batch of batches) this.refreshCounts(batch.batch_id, "inspection_required");
    });
  }

  private refreshCounts(batchId: string, forcedState?: BatchState): BatchRecord {
    const counts = this.database.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN state='pending' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN state='running' THEN 1 ELSE 0 END) AS running,
        SUM(CASE WHEN state='succeeded' THEN 1 ELSE 0 END) AS succeeded,
        SUM(CASE WHEN state='failed' THEN 1 ELSE 0 END) AS failed,
        SUM(CASE WHEN state='unknown' THEN 1 ELSE 0 END) AS unknown_count,
        SUM(CASE WHEN state='cancelled' THEN 1 ELSE 0 END) AS cancelled
      FROM gateway_batch_children WHERE batch_id=?
    `).get(batchId) as Record<string, number>;
    const current = this.getBatch(batchId);
    let state = forcedState ?? current.state;
    const pending = Number(counts.pending || 0);
    const running = Number(counts.running || 0);
    const succeeded = Number(counts.succeeded || 0);
    const failed = Number(counts.failed || 0);
    const unknown = Number(counts.unknown_count || 0);
    const cancelled = Number(counts.cancelled || 0);
    if (!forcedState && current.state === "running" && pending === 0 && running === 0) {
      if (unknown > 0) state = "inspection_required";
      else if (succeeded === Number(counts.total || 0)) state = "completed";
      else if (succeeded > 0) state = "partial";
      else if (cancelled === Number(counts.total || 0)) state = "cancelled";
      else state = "failed";
    }
    const now = this.instant();
    const terminalAt = TERMINAL_BATCH_STATES.has(state) ? now : current.terminalAt;
    this.database.prepare(`
      UPDATE gateway_batches
      SET state=?, total_children=?, pending_children=?, running_children=?, succeeded_children=?,
          failed_children=?, unknown_children=?, cancelled_children=?, updated_at=?, terminal_at=?, revision=revision+1
      WHERE batch_id=?
    `).run(
      state,
      Number(counts.total || 0),
      pending,
      running,
      succeeded,
      failed,
      unknown,
      cancelled,
      now,
      terminalAt,
      batchId,
    );
    return this.getBatch(batchId);
  }

  create(input: CreateBatchInput): BatchDetail {
    const name = exactString(input.name, "batch name", 200);
    if (!BATCH_MODES.includes(input.mode)) throw new TypeError("batch mode is invalid");
    const catalogDigest = exactDigest(input.catalogDigest, "catalog digest");
    const concurrency = exactConcurrency(input.concurrency, input.mode);
    if (!Array.isArray(input.children) || input.children.length < 1 || input.children.length > MAX_BATCH_CHILDREN) {
      throw new TypeError(`batch must contain 1 through ${MAX_BATCH_CHILDREN} children`);
    }
    const batchId = input.batchId
      ? exactName(input.batchId, "batch id")
      : `bat:${randomUUID()}`;
    const normalized = input.children.map((child, index) => {
      if (!isJsonObject(child.arguments)) throw new TypeError(`child ${index + 1} arguments must be an object`);
      const argumentsClone = structuredClone(child.arguments);
      const text = canonicalJson(argumentsClone);
      const bytes = Buffer.byteLength(text, "utf8");
      if (bytes > MAX_BATCH_ARGUMENT_BYTES) {
        throw new RangeError(`child ${index + 1} arguments exceed ${MAX_BATCH_ARGUMENT_BYTES} bytes`);
      }
      const id = childId(child.childId, index + 1);
      const argumentCourseId = typeof argumentsClone.course_id === "string"
        ? argumentsClone.course_id
        : undefined;
      const courseId = resolvedCourseId(child.courseId || argumentCourseId, `child ${index + 1} course id`);
      const dependencyChildIds = (child.dependencyChildIds || []).map((dependency: string) => (
        exactName(dependency, `child ${index + 1} dependency id`)
      ));
      if (new Set(dependencyChildIds).size !== dependencyChildIds.length) {
        throw new TypeError(`child ${index + 1} dependency ids must be unique`);
      }
      const requestDigest = sha256Json(argumentsClone);
      return {
        childId: id,
        ordinal: index + 1,
        courseId,
        publicToolName: exactName(child.publicToolName, "public tool name"),
        sourceId: exactName(child.sourceId, "source id"),
        sourceToolName: exactName(child.sourceToolName, "source tool name"),
        readOnly: child.readOnly === true,
        arguments: argumentsClone,
        requestDigest,
        idempotencyKey: child.idempotencyKey
          ? exactName(child.idempotencyKey, "idempotency key")
          : `batch:${sha256Text(`${batchId}\0${id}`).slice(0, 48)}`,
        sourceOperationId: child.sourceOperationId
          ? exactName(child.sourceOperationId, "source operation id")
          : (input.mode === "stage_writes"
            ? `operation:${sha256Text(`${batchId}\0${id}\0source`).slice(0, 48)}`
            : null),
        dependencyChildIds,
        ...(child.resultBinding ? { resultBinding: normalizeCanvasResultBinding(child.resultBinding) } : {}),
        targetDigest: sha256Json({
          courseId,
          publicToolName: child.publicToolName,
          sourceId: child.sourceId,
          sourceToolName: child.sourceToolName,
          requestDigest,
          ...(child.resultBinding ? { resultBinding: normalizeCanvasResultBinding(child.resultBinding) } : {}),
        }),
        sourceObservationDigest: child.sourceObservationDigest
          ? exactDigest(child.sourceObservationDigest, "source observation digest")
          : sha256Text("source_observation_not_supplied"),
        readbackSpecDigest: child.readbackSpecDigest
          ? exactDigest(child.readbackSpecDigest, "child readback spec digest")
          : sha256Json({ sourceId: child.sourceId, sourceToolName: child.sourceToolName, courseId }),
        correctionFactsDigest: child.correctionFactsDigest
          ? exactDigest(child.correctionFactsDigest, "child correction facts digest")
          : sha256Text("no_correction_facts"),
        bytes,
      };
    });
    if (new Set(normalized.map((child) => child.childId)).size !== normalized.length) {
      throw new TypeError("batch child ids must be unique");
    }
    if (new Set(normalized.map((child) => child.idempotencyKey)).size !== normalized.length) {
      throw new TypeError("batch child idempotency keys must be unique");
    }
    const knownChildIds = new Set(normalized.map((child) => child.childId));
    for (const child of normalized) {
      if (child.dependencyChildIds.includes(child.childId) || child.dependencyChildIds.some((id: string) => !knownChildIds.has(id))) {
        throw new TypeError(`child ${child.childId} has an invalid dependency`);
      }
    }
    for (const child of normalized) {
      if (!child.resultBinding) continue;
      const source = normalized.find((candidate) => candidate.childId === child.resultBinding!.sourceChildId);
      if (!source) throw new TypeError(`child ${child.childId} result binding source does not exist`);
      validateCanvasResultBinding(child.resultBinding, source as CanvasBindingChild, child as CanvasBindingChild);
    }
    const dependencyState = new Map<string, "visiting" | "visited">();
    const visit = (childIdValue: string): void => {
      const state = dependencyState.get(childIdValue);
      if (state === "visiting") throw new TypeError("batch child dependencies must not contain a cycle");
      if (state === "visited") return;
      dependencyState.set(childIdValue, "visiting");
      const child = normalized.find((candidate) => candidate.childId === childIdValue)!;
      for (const dependency of child.dependencyChildIds) visit(dependency);
      dependencyState.set(childIdValue, "visited");
    };
    for (const child of normalized) visit(child.childId);
    const totalBytes = normalized.reduce((sum, child) => sum + child.bytes, 0);
    if (totalBytes > MAX_BATCH_MANIFEST_BYTES) {
      throw new RangeError(`batch arguments exceed ${MAX_BATCH_MANIFEST_BYTES} bytes`);
    }
    if (input.mode === "read_only" && normalized.some((child) => !child.readOnly)) {
      throw new TypeError("read_only batches may contain only read-only children");
    }
    if (input.mode === "stage_writes" && normalized.some((child) => child.readOnly)) {
      throw new TypeError("stage_writes batches may contain only write children");
    }
    const now = this.instant();
    const courseSet = resolveBatchCourseSet(input.courseSet || {
      source: "explicit",
      courseIds: [...new Set(normalized.map((child) => child.courseId))],
      complete: true,
      paginationComplete: true,
    });
    const courseIdsWithChildren = new Set(normalized.map((child) => child.courseId));
    if (
      courseSet.courseIds.some((courseId) => !courseIdsWithChildren.has(courseId))
      || normalized.some((child) => !courseSet.courseIds.includes(child.courseId))
    ) {
      throw new Error("frozen course set and child targets must match exactly");
    }
    const profileDigest = input.profileDigest
      ? exactDigest(input.profileDigest, "profile digest")
      : sha256Text("profile_unbound");
    const planDigest = input.planDigest
      ? exactDigest(input.planDigest, "plan digest")
      : sha256Json(normalized.map((child) => ({
        childId: child.childId,
        targetDigest: child.targetDigest,
        dependencyChildIds: child.dependencyChildIds,
      })));
    const approvalPreviewDigest = input.approvalPreviewDigest
      ? exactDigest(input.approvalPreviewDigest, "approval preview digest")
      : sha256Json(normalized.map((child) => ({ childId: child.childId, targetDigest: child.targetDigest })));
    const requestEstimate = input.requestEstimate === undefined
      ? normalized.length
      : exactNonNegativeInteger(input.requestEstimate, "request estimate", 1_000_000);
    const readbackSpecDigest = input.readbackSpecDigest
      ? exactDigest(input.readbackSpecDigest, "readback spec digest")
      : sha256Json(normalized.map((child) => child.readbackSpecDigest));
    const correctionFactsDigest = input.correctionFactsDigest
      ? exactDigest(input.correctionFactsDigest, "correction facts digest")
      : sha256Json(normalized.map((child) => child.correctionFactsDigest));
    const expiresAt = input.expiresAt
      ? exactIsoInstant(input.expiresAt, "batch expiry")
      : new Date(this.now().getTime() + 60 * 60 * 1000).toISOString();
    if (Date.parse(expiresAt) <= Date.parse(now)) throw new Error("batch expiry must be in the future");
    const ratePolicy = exactRatePolicy(input.ratePolicy);
    const requestedBy = normalizeRequestedBy(input.requestedBy);
    const manifest: FrozenBatchManifest = {
      schema: "morrow.batch-manifest.v2",
      batchId,
      ...(requestedBy ? { requestedBy } : {}),
      operationFamily: exactName(input.operationFamily || "batch", "operation family"),
      catalogDigest,
      profileDigest,
      planDigest,
      courseSet,
      approvalPreviewDigest,
      approvalCoverageChildCount: normalized.filter((child) => !child.resultBinding).length,
      requestEstimate,
      byteEstimate: totalBytes,
      readbackSpecDigest,
      correctionFactsDigest,
      expiresAt,
      ratePolicy,
      ...(input.forceReview === true ? { forceReview: true } : {}),
      children: normalized.map((child) => ({
        childId: child.childId,
        ordinal: child.ordinal,
        courseId: child.courseId,
        targetDigest: child.targetDigest,
        planFragmentDigest: sha256Json({ planDigest, childId: child.childId, targetDigest: child.targetDigest }),
        sourceObservationDigest: child.sourceObservationDigest,
        readbackSpecDigest: child.readbackSpecDigest,
        correctionFactsDigest: child.correctionFactsDigest,
        dependencyChildIds: child.dependencyChildIds,
        ...(child.resultBinding ? { resultBinding: child.resultBinding } : {}),
      })),
    };
    const manifestDigest = sha256Json(manifest);
    if (Buffer.byteLength(canonicalJson(manifest), "utf8") > MAX_BATCH_MANIFEST_BYTES) {
      throw new RangeError(`batch manifest exceeds ${MAX_BATCH_MANIFEST_BYTES} bytes`);
    }
    this.transaction(() => {
      this.database.prepare(`
        INSERT INTO gateway_batches(
          batch_id, name, mode, catalog_digest, manifest_digest, state, concurrency,
          total_children, pending_children, running_children, succeeded_children,
          failed_children, unknown_children, cancelled_children, created_at, updated_at, revision,
          requested_by_json, force_review
        ) VALUES (?, ?, ?, ?, ?, 'planned', ?, ?, ?, 0, 0, 0, 0, 0, ?, ?, 1, ?, ?)
      `).run(
        batchId,
        name,
        input.mode,
        catalogDigest,
        manifestDigest,
        concurrency,
        normalized.length,
        normalized.length,
        now,
        now,
        requestedBy ? JSON.stringify(requestedBy) : null,
        input.forceReview === true ? 1 : 0,
      );
      const encryptedManifestValue = encryptedManifest(this.key, batchId, manifestDigest, manifest);
      this.database.prepare(`
        INSERT INTO gateway_batch_manifests(
          batch_id, manifest_digest, manifest_ciphertext, manifest_iv, manifest_tag
        ) VALUES (?, ?, ?, ?, ?)
      `).run(
        batchId,
        manifestDigest,
        encryptedManifestValue.ciphertext,
        encryptedManifestValue.iv,
        encryptedManifestValue.tag,
      );
      const insert = this.database.prepare(`
        INSERT INTO gateway_batch_children(
          batch_id, child_id, ordinal, public_tool_name, source_id, source_tool_name, read_only,
          request_digest, request_ciphertext, request_iv, request_tag, idempotency_key,
          source_operation_id, state, attempt_count, created_at, updated_at, revision
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, 1)
      `);
      for (const child of normalized) {
        const encrypted = encryptedRequest(
          this.key,
          batchId,
          child.childId,
          child.requestDigest,
          child.arguments,
        );
        insert.run(
          batchId,
          child.childId,
          child.ordinal,
          child.publicToolName,
          child.sourceId,
          child.sourceToolName,
          child.readOnly ? 1 : 0,
          child.requestDigest,
          encrypted.ciphertext,
          encrypted.iv,
          encrypted.tag,
          child.idempotencyKey,
          child.sourceOperationId,
          now,
          now,
        );
      }
    });
    return this.get(batchId);
  }

  getBatch(batchIdValue: string): BatchRecord {
    this.assertOpen();
    const batchId = exactName(batchIdValue, "batch id");
    const row = this.selectBatch.get(batchId) as BatchRow | undefined;
    if (!row) throw new Error("batch does not exist");
    return batchRecord(row);
  }

  bindGatewayOperation(
    batchIdValue: string,
    childIdValue: string,
    operationIdValue: string,
    operationStateValue: string,
  ): BatchChildRecord {
    const batchId = exactName(batchIdValue, "batch id");
    const childIdValueResolved = exactName(childIdValue, "child id");
    const operationId = exactName(operationIdValue, "gateway operation id");
    const operationState = exactName(operationStateValue, "gateway operation state");
    return this.transaction(() => {
      const current = this.selectChild.get(batchId, childIdValueResolved) as ChildRow | undefined;
      if (!current) throw new Error("batch child does not exist");
      if (current.state !== "pending") throw new Error("only a pending batch child can bind its frozen operation");
      if (current.gateway_operation_id && current.gateway_operation_id !== operationId) {
        throw new Error("batch child is already bound to a different gateway operation");
      }
      this.database.prepare(`
        UPDATE gateway_batch_children
        SET gateway_operation_id=?, gateway_operation_state=?, updated_at=?, revision=revision+1
        WHERE batch_id=? AND child_id=?
      `).run(operationId, operationState, this.instant(), batchId, childIdValueResolved);
      return childRecord(this.selectChild.get(batchId, childIdValueResolved) as ChildRow);
    });
  }

  deferSourceSettlement(batchIdValue: string): BatchRecord {
    const batchId = exactName(batchIdValue, "batch id");
    return this.transaction(() => {
      this.getBatch(batchId);
      this.database.prepare(`
        UPDATE gateway_batches
        SET state='paused', terminal_at=NULL, updated_at=?, revision=revision+1
        WHERE batch_id=?
      `).run(this.instant(), batchId);
      return this.getBatch(batchId);
    });
  }

  finalizeSourceSettlement(
    batchIdValue: string,
    state: "completed" | "partial" | "failed" | "cancelled" | "inspection_required",
  ): BatchRecord {
    const batchId = exactName(batchIdValue, "batch id");
    return this.transaction(() => {
      this.getBatch(batchId);
      const now = this.instant();
      this.database.prepare(`
        UPDATE gateway_batches
        SET state=?, terminal_at=?, updated_at=?, revision=revision+1
        WHERE batch_id=?
      `).run(state, now, now, batchId);
      return this.getBatch(batchId);
    });
  }

  getManifest(batchIdValue: string): FrozenBatchManifest {
    this.assertOpen();
    const batchId = exactName(batchIdValue, "batch id");
    const row = this.selectManifest.get(batchId) as ManifestRow | undefined;
    if (!row) throw new Error("batch manifest does not exist");
    return decryptedManifest(this.key, row);
  }

  readRateStates(batchIdValue: string): readonly BatchRateState[] {
    this.assertOpen();
    const batchId = exactName(batchIdValue, "batch id");
    this.getBatch(batchId);
    const rows = this.database.prepare(`
      SELECT * FROM gateway_batch_rate_state WHERE batch_id=? ORDER BY source_id ASC
    `).all(batchId) as unknown as RateStateRow[];
    const now = this.now().getTime();
    return rows.map((row) => {
      const parsed = JSON.parse(row.policy_json) as unknown;
      if (!isJsonObject(parsed) || Object.keys(parsed).some((key) => !["requestCost", "rateLimitRemaining"].includes(key))) {
        throw new Error("batch rate state policy is invalid");
      }
      const checked = exactRatePolicy(parsed);
      const policy = {
        ...(checked.requestCost === undefined ? {} : { requestCost: checked.requestCost }),
        ...(checked.rateLimitRemaining === undefined ? {} : { rateLimitRemaining: checked.rateLimitRemaining }),
      };
      const observedAt = exactIsoInstant(row.observed_at, "batch rate observation time");
      const notBeforeAt = row.not_before_at === null
        ? null : exactIsoInstant(row.not_before_at, "batch rate not-before time");
      const observedTime = Date.parse(observedAt);
      const notBeforeTime = notBeforeAt === null ? null : Date.parse(notBeforeAt);
      const delayDuration = notBeforeTime === null ? 0 : notBeforeTime - observedTime;
      if (
        notBeforeTime !== null
        && (!Number.isSafeInteger(delayDuration) || delayDuration < 0 || delayDuration > 600_000)
      ) {
        throw new Error("batch rate state deadline is invalid");
      }
      return {
        schema: "morrow.batch-rate-state.v1" as const,
        batchId,
        sourceId: exactName(row.source_id, "batch rate source id"),
        policy,
        notBeforeAt,
        observedAt,
        remainingDelayMs: notBeforeTime === null ? 0 : Math.max(0, notBeforeTime - now),
      };
    });
  }

  recordRateState(
    batchIdValue: string,
    sourceIdValue: string,
    policyValue: BatchRatePolicyInput,
    delayMsValue: number,
  ): BatchRateState {
    const batchId = exactName(batchIdValue, "batch id");
    const sourceId = exactName(sourceIdValue, "batch rate source id");
    const checked = exactRatePolicy(policyValue);
    const policy = {
      ...(checked.requestCost === undefined ? {} : { requestCost: checked.requestCost }),
      ...(checked.rateLimitRemaining === undefined ? {} : { rateLimitRemaining: checked.rateLimitRemaining }),
    };
    const delayMs = exactNonNegativeInteger(delayMsValue, "batch rate delay", 600_000);
    this.transaction(() => {
      this.getBatch(batchId);
      const observedAt = this.instant();
      const notBeforeAt = delayMs === 0
        ? null : new Date(Date.parse(observedAt) + delayMs).toISOString();
      this.database.prepare(`
        INSERT INTO gateway_batch_rate_state(batch_id, source_id, policy_json, not_before_at, observed_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(batch_id, source_id) DO UPDATE SET
          policy_json=excluded.policy_json,
          not_before_at=excluded.not_before_at,
          observed_at=excluded.observed_at
      `).run(batchId, sourceId, canonicalJson(policy), notBeforeAt, observedAt);
    });
    return this.readRateStates(batchId).find((state) => state.sourceId === sourceId)!;
  }

  clearRateDelays(batchIdValue: string): void {
    const batchId = exactName(batchIdValue, "batch id");
    this.transaction(() => {
      this.getBatch(batchId);
      this.database.prepare(`
        UPDATE gateway_batch_rate_state SET not_before_at=NULL WHERE batch_id=? AND not_before_at IS NOT NULL
      `).run(batchId);
    });
  }

  get(batchIdValue: string): BatchDetail {
    const batch = this.getBatch(batchIdValue);
    const manifest = this.getManifest(batch.batchId);
    const rows = this.database.prepare(`
      SELECT * FROM gateway_batch_children WHERE batch_id=? ORDER BY ordinal ASC
    `).all(batch.batchId) as unknown as ChildRow[];
    return { batch, manifest, children: rows.map(childRecord) };
  }

  listChildren(batchIdValue: string, offsetValue = 0, limitValue = 100): {
    readonly batch: BatchRecord;
    readonly offset: number;
    readonly returned: number;
    readonly nextOffset: number | null;
    readonly children: readonly BatchChildRecord[];
  } {
    const batch = this.getBatch(batchIdValue);
    const offset = Math.max(0, Math.trunc(offsetValue));
    const limit = Math.max(1, Math.min(Math.trunc(limitValue), 500));
    const rows = this.database.prepare(`
      SELECT * FROM gateway_batch_children
      WHERE batch_id=? ORDER BY ordinal ASC LIMIT ? OFFSET ?
    `).all(batch.batchId, limit, offset) as unknown as ChildRow[];
    return {
      batch,
      offset,
      returned: rows.length,
      nextOffset: offset + rows.length < batch.totalChildren ? offset + rows.length : null,
      children: rows.map(childRecord),
    };
  }

  list(limitValue = 50): readonly BatchRecord[] {
    this.assertOpen();
    const limit = Math.max(1, Math.min(Number(limitValue) || 50, 200));
    return (this.database.prepare(`
      SELECT * FROM gateway_batches ORDER BY created_at DESC, batch_id DESC LIMIT ?
    `).all(limit) as unknown as BatchRow[]).map(batchRecord);
  }

  listPage(offsetValue = 0, limitValue = 100): {
    readonly batches: readonly BatchRecord[];
    readonly nextOffset: number | null;
  } {
    this.assertOpen();
    const offset = Math.max(0, Math.trunc(offsetValue));
    const limit = Math.max(1, Math.min(Math.trunc(limitValue), 500));
    const rows = this.database.prepare(`
      SELECT * FROM gateway_batches ORDER BY created_at ASC, batch_id ASC LIMIT ? OFFSET ?
    `).all(limit, offset) as unknown as BatchRow[];
    const total = this.database.prepare("SELECT COUNT(*) AS count FROM gateway_batches").get() as { count: number };
    return {
      batches: rows.map(batchRecord),
      nextOffset: offset + rows.length < Number(total.count || 0) ? offset + rows.length : null,
    };
  }

  listNonterminal(offsetValue = 0, limitValue = 100): {
    readonly batches: readonly BatchRecord[];
    readonly nextOffset: number | null;
  } {
    this.assertOpen();
    const offset = Math.max(0, Math.trunc(offsetValue));
    const limit = Math.max(1, Math.min(Math.trunc(limitValue), 500));
    const rows = this.database.prepare(`
      SELECT * FROM gateway_batches
      WHERE state IN ('planned','running','paused','inspection_required')
      ORDER BY created_at ASC, batch_id ASC LIMIT ? OFFSET ?
    `).all(limit, offset) as unknown as BatchRow[];
    const total = this.database.prepare(`
      SELECT COUNT(*) AS count FROM gateway_batches
      WHERE state IN ('planned','running','paused','inspection_required')
    `).get() as { count: number };
    return {
      batches: rows.map(batchRecord),
      nextOffset: offset + rows.length < Number(total.count || 0) ? offset + rows.length : null,
    };
  }

  hasActiveBatches(): boolean {
    this.assertOpen();
    const row = this.database.prepare(`
      SELECT 1 FROM gateway_batches
      WHERE state='running' LIMIT 1
    `).get();
    return row !== undefined;
  }

  pause(batchIdValue: string): BatchRecord {
    const batchId = exactName(batchIdValue, "batch id");
    return this.transaction(() => {
      const current = this.getBatch(batchId);
      if (!new Set<BatchState>(["planned", "running"]).has(current.state)) return current;
      this.database.prepare(`
        UPDATE gateway_batches SET state='paused', updated_at=?, revision=revision+1 WHERE batch_id=?
      `).run(this.instant(), batchId);
      return this.getBatch(batchId);
    });
  }

  cancel(batchIdValue: string, irreversibleOperationIdsValue: readonly string[] = []): BatchRecord {
    const batchId = exactName(batchIdValue, "batch id");
    const irreversibleOperationIds = [...new Set(irreversibleOperationIdsValue.map((value) => (
      exactName(value, "irreversible gateway operation id")
    )))];
    return this.transaction(() => {
      const current = this.getBatch(batchId);
      if (TERMINAL_BATCH_STATES.has(current.state)) return current;
      const now = this.instant();
      if (irreversibleOperationIds.length > 0) {
        const placeholders = irreversibleOperationIds.map(() => "?").join(",");
        this.database.prepare(`
          UPDATE gateway_batch_children
          SET state='unknown', gateway_operation_state='dispatch_reserved_before_batch_cancel',
              error_digest=?, updated_at=?, terminal_at=?, revision=revision+1
          WHERE batch_id=? AND state='pending' AND gateway_operation_id IN (${placeholders})
        `).run(
          sha256Text("dispatch_reserved_before_batch_cancel"),
          now,
          now,
          batchId,
          ...irreversibleOperationIds,
        );
      }
      this.database.prepare(`
        UPDATE gateway_batch_children
        SET state='cancelled',
            gateway_operation_state=CASE WHEN gateway_operation_id IS NULL THEN gateway_operation_state ELSE 'cancelled' END,
            updated_at=?, terminal_at=?, revision=revision+1
        WHERE batch_id=? AND state='pending'
      `).run(now, now, batchId);
      const counts = this.database.prepare(`
        SELECT
          SUM(CASE WHEN state='running' THEN 1 ELSE 0 END) AS running,
          SUM(CASE WHEN state='unknown' THEN 1 ELSE 0 END) AS unknown_count,
          SUM(CASE WHEN state='succeeded' THEN 1 ELSE 0 END) AS succeeded,
          SUM(CASE WHEN state='failed' THEN 1 ELSE 0 END) AS failed
        FROM gateway_batch_children WHERE batch_id=?
      `).get(batchId) as Record<string, number>;
      const forcedState: BatchState = Number(counts.running || 0) > 0 || Number(counts.unknown_count || 0) > 0
        ? "inspection_required"
        : Number(counts.succeeded || 0) > 0 || Number(counts.failed || 0) > 0
          ? "partial"
          : "cancelled";
      return this.refreshCounts(batchId, forcedState);
    });
  }

  quarantine(batchIdValue: string): BatchRecord {
    const batchId = exactName(batchIdValue, "batch id");
    return this.transaction(() => {
      this.getBatch(batchId);
      this.database.prepare(`
        UPDATE gateway_batches SET state='inspection_required', updated_at=?, revision=revision+1 WHERE batch_id=?
      `).run(this.instant(), batchId);
      return this.getBatch(batchId);
    });
  }

  beginRun(
    batchIdValue: string,
    expectedCatalogDigestValue: string,
    expected: { readonly courseSetDigest?: string; readonly profileDigest?: string } = {},
  ): BatchRecord {
    const batchId = exactName(batchIdValue, "batch id");
    const expectedCatalogDigest = exactDigest(expectedCatalogDigestValue, "expected catalog digest");
    return this.transaction(() => {
      const current = this.getBatch(batchId);
      if (TERMINAL_BATCH_STATES.has(current.state)) return current;
      const manifest = this.getManifest(batchId);
      if (current.catalogDigest !== expectedCatalogDigest) {
        this.database.prepare(`
          UPDATE gateway_batches
          SET state='paused', updated_at=?, revision=revision+1 WHERE batch_id=?
        `).run(this.instant(), batchId);
        throw new Error("batch catalog digest is stale; create a new frozen batch");
      }
      if (
        (expected.courseSetDigest && manifest.courseSet.digest !== exactDigest(expected.courseSetDigest, "expected course set digest"))
        || (expected.profileDigest && manifest.profileDigest !== exactDigest(expected.profileDigest, "expected profile digest"))
      ) {
        this.database.prepare(`
          UPDATE gateway_batches SET state='paused', updated_at=?, revision=revision+1 WHERE batch_id=?
        `).run(this.instant(), batchId);
        throw new Error("batch target or profile facts are stale; create a new frozen batch");
      }
      const now = this.instant();
      if (Date.parse(manifest.expiresAt) <= Date.parse(now)) {
        this.database.prepare(`
          UPDATE gateway_batches SET state='paused', updated_at=?, revision=revision+1 WHERE batch_id=?
        `).run(now, batchId);
        throw new Error("batch approval preview has expired; create a new frozen batch");
      }
      this.database.prepare(`
        UPDATE gateway_batches
        SET state='running', started_at=COALESCE(started_at, ?), updated_at=?, revision=revision+1
        WHERE batch_id=?
      `).run(now, now, batchId);
      return this.getBatch(batchId);
    });
  }

  resume(batchIdValue: string, expectedCatalogDigestValue: string, expected: {
    readonly courseSetDigest?: string;
    readonly profileDigest?: string;
  } = {}): BatchRecord {
    return this.beginRun(batchIdValue, expectedCatalogDigestValue, expected);
  }

  claimPending(batchIdValue: string, limitValue: number): readonly BatchChildRecord[] {
    const batchId = exactName(batchIdValue, "batch id");
    const requested = Math.trunc(Number(limitValue));
    if (!Number.isFinite(requested) || requested < 1) return [];
    const limit = Math.min(requested, 500);
    return this.transaction(() => {
      const batch = this.getBatch(batchId);
      if (batch.state !== "running") return [];
      const manifest = this.getManifest(batchId);
      const dependencyStateRows = this.database.prepare(`
        SELECT child_id, state FROM gateway_batch_children WHERE batch_id=?
      `).all(batchId) as { child_id: string; state: BatchChildState }[];
      const dependencyStates = new Map(dependencyStateRows.map((row) => [row.child_id, row.state]));
      const dependenciesByChild = new Map(
        manifest.children.map((child) => [child.childId, child.dependencyChildIds]),
      );
      const manifestChildren = new Map(manifest.children.map((child) => [child.childId, child]));
      const rows = this.database.prepare(`
        SELECT * FROM gateway_batch_children
        WHERE batch_id=? AND state='pending'
        ORDER BY ordinal ASC
      `).all(batchId) as unknown as ChildRow[];
      const now = this.instant();
      const update = this.database.prepare(`
        UPDATE gateway_batch_children
        SET state='running', attempt_count=attempt_count+1, started_at=COALESCE(started_at, ?),
            updated_at=?, revision=revision+1
        WHERE batch_id=? AND child_id=? AND state='pending'
      `);
      const claimed: BatchChildRecord[] = [];
      // A dependency that reached a terminal state without succeeding can never
      // release its dependent, so the dependent settles for inspection instead
      // of waiting for a claim that will never come. settleResultBindings
      // already does this for a result-bound child; a plain depends_on child is
      // released or stranded only here. The sweep repeats until it is stable so
      // a dependent of a child stranded in this pass is stranded too.
      const strandUnreachable = this.database.prepare(`
        UPDATE gateway_batch_children
        SET state='unknown', gateway_operation_state='dependency_unverified', error_digest=?,
            updated_at=?, terminal_at=?, revision=revision+1
        WHERE batch_id=? AND child_id=? AND state='pending'
      `);
      const unreachableDigest = sha256Text("dependency_did_not_succeed");
      for (let stranded = true; stranded;) {
        stranded = false;
        for (const row of rows) {
          if (dependencyStates.get(row.child_id) !== "pending") continue;
          const dependencies = dependenciesByChild.get(row.child_id) || [];
          const blocked = dependencies.some((dependency) => {
            const state = dependencyStates.get(dependency);
            return state !== undefined && state !== "succeeded" && TERMINAL_CHILD_STATES.has(state);
          });
          if (!blocked) continue;
          const marked = strandUnreachable.run(unreachableDigest, now, now, batchId, row.child_id);
          if (Number(marked.changes) !== 1) continue;
          dependencyStates.set(row.child_id, "unknown");
          stranded = true;
        }
      }
      // Dependency order is a graph property, not an ordinal-prefix property.
      // Creation caps the complete manifest at MAX_BATCH_CHILDREN, so scanning
      // every pending row here is bounded and guarantees that a ready child
      // after any blocked prefix is considered on this run.
      for (const row of rows) {
        if (claimed.length >= limit) break;
        if (dependencyStates.get(row.child_id) !== "pending") continue;
        const dependencies = dependenciesByChild.get(row.child_id) || [];
        if (dependencies.some((dependency) => dependencyStates.get(dependency) !== "succeeded")) continue;
        const manifestChild = manifestChildren.get(row.child_id);
        if (manifestChild?.resultBinding && (!hasBoundRequest(row) || !row.gateway_operation_id)) continue;
        const result = update.run(now, now, batchId, row.child_id);
        if (Number(result.changes) === 1) {
          claimed.push(childRecord(this.selectChild.get(batchId, row.child_id) as ChildRow));
        }
      }
      this.refreshCounts(batchId);
      return claimed;
    });
  }

  readArguments(batchIdValue: string, childIdValue: string): JsonObject {
    this.assertOpen();
    const batchId = exactName(batchIdValue, "batch id");
    const childIdResolved = exactName(childIdValue, "child id");
    const row = this.selectChild.get(batchId, childIdResolved) as ChildRow | undefined;
    if (!row) throw new Error("batch child does not exist");
    return decryptedBoundRequest(this.key, row) || decryptedRequest(this.key, row);
  }

  readResult(batchIdValue: string, childIdValue: string): JsonObject | null {
    this.assertOpen();
    const batchId = exactName(batchIdValue, "batch id");
    const childIdResolved = exactName(childIdValue, "child id");
    const row = this.selectChild.get(batchId, childIdResolved) as ChildRow | undefined;
    if (!row) throw new Error("batch child does not exist");
    return decryptedResult(this.key, row);
  }

  /**
   * A result-bound child remains inert until its source has an authenticated
   * verified result. This runs in the same SQLite transaction that persists
   * the source settlement, so a restart cannot expose an unbound dependent.
   */
  private settleResultBindings(
    batchId: string,
    sourceRow: ChildRow,
    result: BatchExecutionResult,
    now: string,
  ): void {
    const manifest = this.getManifest(batchId);
    const sourceManifest = manifest.children.find((child) => child.childId === sourceRow.child_id);
    if (!sourceManifest) throw new Error("batch source child is absent from its manifest");
    const dependents = manifest.children.filter((child) => child.resultBinding?.sourceChildId === sourceRow.child_id);
    if (dependents.length === 0) return;
    const sourceArguments = decryptedBoundRequest(this.key, sourceRow) || decryptedRequest(this.key, sourceRow);
    const source: CanvasBindingChild = {
      childId: sourceRow.child_id,
      courseId: sourceManifest.courseId,
      publicToolName: sourceRow.public_tool_name,
      sourceId: sourceRow.source_id,
      sourceToolName: sourceRow.source_tool_name,
      arguments: sourceArguments,
      dependencyChildIds: sourceManifest.dependencyChildIds,
    };
    const markUnavailable = this.database.prepare(`
      UPDATE gateway_batch_children
      SET state='unknown', gateway_operation_state='dependency_unverified', error_digest=?,
          updated_at=?, terminal_at=?, revision=revision+1
      WHERE batch_id=? AND child_id=? AND state='pending'
    `);
    const saveBound = this.database.prepare(`
      UPDATE gateway_batch_children
      SET bound_request_digest=?, bound_request_ciphertext=?, bound_request_iv=?, bound_request_tag=?,
          updated_at=?, revision=revision+1
      WHERE batch_id=? AND child_id=? AND state='pending'
        AND bound_request_digest IS NULL AND bound_request_ciphertext IS NULL
        AND bound_request_iv IS NULL AND bound_request_tag IS NULL
    `);
    const canBind = result.state === "succeeded"
      && result.gatewayOperationState === "verified"
      && result.resultPayload !== undefined;
    for (const dependentManifest of dependents) {
      const dependentRow = this.selectChild.get(batchId, dependentManifest.childId) as ChildRow | undefined;
      if (!dependentRow) throw new Error("batch result-bound child is absent from storage");
      if (dependentRow.state !== "pending") continue;
      if (!canBind) {
        markUnavailable.run(
          sha256Text("result_binding_source_not_verified"),
          now,
          now,
          batchId,
          dependentRow.child_id,
        );
        continue;
      }
      try {
        const dependent: CanvasBindingChild = {
          childId: dependentRow.child_id,
          courseId: dependentManifest.courseId,
          publicToolName: dependentRow.public_tool_name,
          sourceId: dependentRow.source_id,
          sourceToolName: dependentRow.source_tool_name,
          arguments: decryptedRequest(this.key, dependentRow),
          dependencyChildIds: dependentManifest.dependencyChildIds,
        };
        const bound = bindCanvasResultArguments(
          dependentManifest.resultBinding!,
          source,
          dependent,
          result.resultPayload!,
        );
        const digest = sha256Json(bound);
        const encrypted = encryptedBoundRequest(this.key, batchId, dependent.childId, digest, bound);
        const saved = saveBound.run(
          digest,
          encrypted.ciphertext,
          encrypted.iv,
          encrypted.tag,
          now,
          batchId,
          dependent.childId,
        );
        if (Number(saved.changes) !== 1) throw new Error("batch bound request changed before persistence");
      } catch {
        markUnavailable.run(
          sha256Text("result_binding_artifact_unavailable"),
          now,
          now,
          batchId,
          dependentRow.child_id,
        );
      }
    }
  }

  settleChild(
    batchIdValue: string,
    childIdValue: string,
    result: BatchExecutionResult,
  ): BatchChildRecord {
    const batchId = exactName(batchIdValue, "batch id");
    const childIdResolved = exactName(childIdValue, "child id");
    if (!new Set(["succeeded", "failed", "unknown"]).has(result.state)) {
      throw new TypeError("batch child result state is invalid");
    }
    const resultDigest = exactDigest(result.resultDigest, "result digest");
    const gatewayOperationId = result.gatewayOperationId
      ? exactName(result.gatewayOperationId, "gateway operation id")
      : null;
    const gatewayOperationState = result.gatewayOperationState
      ? exactString(result.gatewayOperationState, "gateway operation state", 120)
      : null;
    const sourceResultState = result.sourceResultState
      ? exactString(result.sourceResultState, "source result state", 120)
      : null;
    const sourceTaskId = result.sourceTaskId
      ? exactString(result.sourceTaskId, "source task id", 160)
      : null;
    const errorDigest = result.errorDigest
      ? exactDigest(result.errorDigest, "error digest")
      : null;
    const resultPayload = result.resultPayload;
    if (resultPayload !== undefined) {
      if (result.state !== "succeeded") throw new TypeError("only successful batch children may retain a result payload");
      if (sha256Json(resultPayload) !== resultDigest) throw new Error("batch child result payload does not match its digest");
    }
    const now = this.instant();
    return this.transaction(() => {
      const row = this.selectChild.get(batchId, childIdResolved) as ChildRow | undefined;
      if (!row) throw new Error("batch child does not exist");
      if (row.state !== "running") throw new Error(`cannot settle child from ${row.state}`);
      const encryptedPayload = resultPayload === undefined
        ? null
        : encryptedResult(this.key, batchId, childIdResolved, resultDigest, resultPayload);
      this.database.prepare(`
        UPDATE gateway_batch_children
        SET state=?, gateway_operation_id=?, gateway_operation_state=?, source_result_state=?,
            source_task_id=?, result_digest=?, result_ciphertext=?, result_iv=?, result_tag=?, error_digest=?, updated_at=?, terminal_at=?, revision=revision+1
        WHERE batch_id=? AND child_id=? AND state='running'
      `).run(
        result.state,
        gatewayOperationId,
        gatewayOperationState,
        sourceResultState,
        sourceTaskId,
        resultDigest,
        encryptedPayload?.ciphertext || null,
        encryptedPayload?.iv || null,
        encryptedPayload?.tag || null,
        errorDigest,
        now,
        now,
        batchId,
        childIdResolved,
      );
      this.settleResultBindings(batchId, row, result, now);
      this.refreshCounts(batchId);
      return childRecord(this.selectChild.get(batchId, childIdResolved) as ChildRow);
    });
  }

  finishWindow(batchIdValue: string): BatchRecord {
    return this.transaction(() => this.refreshCounts(exactName(batchIdValue, "batch id")));
  }

  close(): void {
    if (this.closed) return;
    this.database.close();
    this.closed = true;
  }
}

export function batchDetailProjection(detail: BatchDetail): JsonObject {
  return {
    batch: detail.batch,
    manifest: detail.manifest,
    children: detail.children,
  };
}

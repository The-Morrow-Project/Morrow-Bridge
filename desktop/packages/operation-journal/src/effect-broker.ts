import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isJsonObject, normalizeRequestedBy, sha256Json, sha256Text, type JsonObject, type RequestedByIdentity } from "@morrow/contracts";
import { openExactPrivateSqliteDatabase } from "@morrow/gateway-core";
import {
  ensureCausalSequenceTable,
  exactCausalSequence,
  nextDurableCausalSequence,
  type CausalSequenceAllocator,
} from "./causal-sequence.js";

export const EFFECT_OPERATION_STATES = Object.freeze([
  "awaiting_approval",
  "approved",
  "dispatching",
  "awaiting_inner_approval",
  "awaiting_verification",
  "verified",
  "failed",
  "applied_or_unknown",
  "cancelled",
  "closed_by_person",
] as const);

export type EffectOperationState = typeof EFFECT_OPERATION_STATES[number];

/**
 * What a fresh read of the provider showed after a change: the approved result, a proven other
 * result, or nothing Morrow could compare.
 */
export type EffectReadbackOutcome = "verified" | "mismatch" | "unconfirmed";
const READBACK_OUTCOMES: readonly EffectReadbackOutcome[] = ["verified", "mismatch", "unconfirmed"];

export type EffectVerificationStatus = "not_requested" | EffectReadbackOutcome;

/**
 * What the write itself did, when the connector read the target before sending.
 * `changed` and `already_matched` accompany a verified readback; `not_applied`
 * and `diverged` accompany a mismatch.
 */
export type EffectVerificationEffect = "changed" | "already_matched" | "not_applied" | "diverged";
const VERIFICATION_EFFECTS: readonly EffectVerificationEffect[] = ["changed", "already_matched", "not_applied", "diverged"];

/**
 * What Morrow needs to plan a one-click restore for a verified change. A page restore names the
 * revision Canvas held before the change and the revision the change created. A field restore keeps
 * only the digested pre-image values; their plaintext lives in the encrypted `restore_binding_json`
 * envelope and never in this plain column. A created-object restore names the exact object Morrow
 * created so the delete can be planned from the verified result, never from a caller value.
 */
export type EffectRestorePoint =
  | {
      readonly kind: "canvas_page_revision";
      readonly courseId: string;
      readonly pageId: string;
      readonly priorRevisionId: string;
      readonly createdRevisionId: string;
    }
  | {
      readonly kind: "fields";
      readonly tool: string;
      readonly target: JsonObject;
      readonly fields: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: "created_object";
      readonly tool: string;
      readonly target: string;
    };

const RESTORE_POINT_KINDS: readonly EffectRestorePoint["kind"][] = ["canvas_page_revision", "fields", "created_object"];
const RESTORE_POINT_MAX_BYTES = 8 * 1024;
const RESTORE_TARGET = /^[^\u0000-\u001f\u007f]{1,1000}$/u;

export const EFFECT_TARGET_IDENTITY_VERSION = "morrow.effect-target.v5";

export interface FrozenReadbackPlan {
  readonly tool: string;
  readonly arguments: JsonObject;
  readonly expectedDigest: string;
}

export interface EffectAuthoritySnapshot {
  readonly profileDigest: string;
  readonly actorDigest: string;
  readonly providerPrincipalDigest: string;
  readonly connectionGeneration: number;
  readonly catalogDigest: string;
  readonly approvalClass: string;
  readonly targetSetDigest: string;
  /**
   * Digests of the same target under the identities an earlier Morrow version
   * stored, such as the slug a Canvas page had before its id was resolved.
   */
  readonly aliasTargetDigests?: readonly string[];
  readonly editPolicyDigest?: string;
  readonly editPolicyRevision?: number;
}

export type EffectAuthorization =
  | { readonly kind: "review" }
  | {
      readonly kind: "edit_scope";
      readonly policyDigest: string;
      readonly policyRevision: number;
    };

export interface CreateEffectOperationInput {
  readonly publicToolName: string;
  readonly sourceId: string;
  readonly sourceToolName: string;
  readonly catalogDigest: string;
  readonly request: JsonObject;
  readonly forwardedRequest: JsonObject;
  readonly sourceOperationId?: string;
  readonly sourceBindingId?: string;
  readonly readback?: FrozenReadbackPlan;
  readonly correctionOf?: string;
  readonly approvalTtlMs?: number;
  readonly authority: EffectAuthoritySnapshot;
  readonly authorization?: EffectAuthorization;
  /** Attention entries recorded when the plan is created, such as a named uncertainty. */
  readonly attention?: readonly (string | JsonObject)[];
  /** The assistant that asked for this operation, as that assistant reported itself. */
  readonly requestedBy?: RequestedByIdentity;
}

export interface EffectOperationRecord {
  readonly schema: "morrow.operation.v1";
  readonly operationId: string;
  readonly publicToolName: string;
  readonly sourceId: string;
  readonly sourceToolName: string;
  readonly catalogDigest: string;
  readonly targetIdentityDigest: string | null;
  readonly targetIdentityVersion: string | null;
  readonly requestDigest: string;
  readonly forwardedRequestDigest: string;
  readonly forwardedRequest: JsonObject;
  readonly planDigest: string;
  readonly plan: JsonObject;
  readonly sourceOperationId: string | null;
  readonly sourceBindingId: string | null;
  readonly readback: FrozenReadbackPlan | null;
  readonly connectorReadDescriptor: JsonObject | null;
  readonly correctionOf: string | null;
  readonly state: EffectOperationState;
  readonly approvalGrantDigest: string | null;
  readonly approvalExpiresAt: string | null;
  readonly approvalConsumedAt: string | null;
  readonly effectReceiptId: string | null;
  readonly dispatchAttempt: number;
  readonly upstreamResultDigest: string | null;
  readonly sourceResultState: string | null;
  readonly sourceTaskId: string | null;
  readonly readbackDigest: string | null;
  readonly hasResultBindingArtifact: boolean;
  readonly personObservedStateDigest: string | null;
  readonly personCloseCausalSequence: number | null;
  readonly verificationStatus: EffectVerificationStatus | null;
  readonly verificationEffect: EffectVerificationEffect | null;
  /** The stored restore point, or null when this change cannot be restored in one click. */
  readonly restorePoint: EffectRestorePoint | null;
  readonly attention: readonly (string | JsonObject)[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly terminalAt: string | null;
}

export interface ProviderEffectBrokerOptions {
  readonly path: string;
  readonly now?: () => Date;
  readonly nextCausalSequence?: CausalSequenceAllocator;
}

export interface EffectOperationListPage {
  readonly operations: readonly EffectOperationRecord[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

export interface EffectOperationStats {
  readonly totalOperationCount: number;
  readonly unresolvedOperationCount: number;
  readonly appliedOrUnknownCount: number;
  readonly dispatchingCount: number;
  /** Sent changes still in `awaiting_verification` or `applied_or_unknown`, the ones a check can revisit. */
  readonly needsCheckingCount: number;
}

interface EffectRow {
  operation_id: string;
  public_tool_name: string;
  source_id: string;
  source_tool_name: string;
  catalog_digest: string;
  target_identity_digest: string | null;
  target_identity_version: string | null;
  provider_principal_digest: string | null;
  request_digest: string;
  forwarded_request_digest: string;
  forwarded_request_json: string;
  plan_digest: string;
  plan_json: string;
  source_operation_id: string | null;
  source_binding_id: string | null;
  readback_json: string | null;
  connector_read_descriptor_json: string | null;
  correction_of: string | null;
  state: EffectOperationState;
  approval_grant_digest: string | null;
  approval_expires_at: string | null;
  approval_consumed_at: string | null;
  effect_receipt_id: string | null;
  dispatch_attempt: number;
  upstream_result_digest: string | null;
  source_result_state: string | null;
  source_task_id: string | null;
  readback_digest: string | null;
  result_binding_artifact_json: string | null;
  person_observed_state_digest: string | null;
  person_close_causal_sequence: number | null;
  verification_status: EffectVerificationStatus | null;
  verification_effect: EffectVerificationEffect | null;
  restore_point_json: string | null;
  restore_binding_json: string | null;
  attention_json: string;
  created_at: string;
  updated_at: string;
  terminal_at: string | null;
}

const IDENTIFIER = /^[A-Za-z0-9_.:@-]{1,160}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const TERMINAL = new Set<EffectOperationState>([
  "verified", "failed", "applied_or_unknown", "cancelled", "closed_by_person",
]);

/**
 * The states in which one sent provider effect still holds its target. A record
 * leaves this set only through a verified readback, a settled failure, or a
 * person-confirmed close-out.
 */
const TARGET_HOLDING_STATES = "'dispatching','awaiting_inner_approval','awaiting_verification','applied_or_unknown'";

/**
 * The states from which a record is still unresolved and can be checked again or
 * closed by a person.
 */
const UNRESOLVED_STATES: readonly EffectOperationState[] = ["awaiting_verification", "applied_or_unknown"];

/**
 * The states a record never left review from, plus the failure the broker only
 * records when the write did not apply. A record in one of these has nothing at
 * the provider to correct.
 */
const NOTHING_SENT_STATES: readonly EffectOperationState[] = ["awaiting_approval", "approved", "cancelled", "failed"];

/**
 * The states a correction can be planned from: Morrow may have sent the write.
 */
export const CORRECTABLE_EFFECT_OPERATION_STATES: ReadonlySet<EffectOperationState> = new Set(
  EFFECT_OPERATION_STATES.filter((state) => !NOTHING_SENT_STATES.includes(state)),
);

/**
 * Whether Morrow may have sent this change, so a correction can be planned for it. A change a
 * fresh read proved the provider saved differently failed after it was sent.
 */
export function isCorrectableEffectOperation(
  record: { readonly state: EffectOperationState; readonly verificationStatus: EffectVerificationStatus | null },
): boolean {
  return CORRECTABLE_EFFECT_OPERATION_STATES.has(record.state)
    || (record.state === "failed" && record.verificationStatus === "mismatch");
}

function encodeOperationListCursor(row: Pick<EffectRow, "created_at" | "operation_id">): string {
  return Buffer.from(JSON.stringify({ createdAt: row.created_at, operationId: row.operation_id }), "utf8").toString("base64url");
}

function parseOperationListCursor(value: string): { readonly createdAt: string; readonly operationId: string } {
  if (typeof value !== "string" || value.length < 8 || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new TypeError("operation list cursor is invalid");
  }
  let text: string;
  try {
    const bytes = Buffer.from(value, "base64url");
    if (bytes.toString("base64url") !== value) throw new Error("non-canonical cursor");
    text = bytes.toString("utf8");
  } catch {
    throw new TypeError("operation list cursor is invalid");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new TypeError("operation list cursor is invalid"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
    || Object.keys(parsed).sort().join(",") !== "createdAt,operationId") {
    throw new TypeError("operation list cursor is invalid");
  }
  const { createdAt, operationId } = parsed as { createdAt?: unknown; operationId?: unknown };
  let canonicalCreatedAt = "";
  try { if (typeof createdAt === "string") canonicalCreatedAt = new Date(createdAt).toISOString(); } catch { /* invalid below */ }
  if (typeof createdAt !== "string" || canonicalCreatedAt !== createdAt) {
    throw new TypeError("operation list cursor is invalid");
  }
  return { createdAt, operationId: identifier(operationId, "operation list cursor operation id") };
}

function encodeNeedsCheckingCursor(row: Pick<EffectRow, "updated_at" | "operation_id">): string {
  return Buffer.from(JSON.stringify({ updatedAt: row.updated_at, operationId: row.operation_id }), "utf8").toString("base64url");
}

function parseNeedsCheckingCursor(value: string): { readonly updatedAt: string; readonly operationId: string } {
  if (typeof value !== "string" || value.length < 8 || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new TypeError("needs-checking cursor is invalid");
  }
  let text: string;
  try {
    const bytes = Buffer.from(value, "base64url");
    if (bytes.toString("base64url") !== value) throw new Error("non-canonical cursor");
    text = bytes.toString("utf8");
  } catch {
    throw new TypeError("needs-checking cursor is invalid");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new TypeError("needs-checking cursor is invalid"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
    || Object.keys(parsed).sort().join(",") !== "operationId,updatedAt") {
    throw new TypeError("needs-checking cursor is invalid");
  }
  const { updatedAt, operationId } = parsed as { updatedAt?: unknown; operationId?: unknown };
  let canonicalUpdatedAt = "";
  try { if (typeof updatedAt === "string") canonicalUpdatedAt = new Date(updatedAt).toISOString(); } catch { /* invalid below */ }
  if (typeof updatedAt !== "string" || canonicalUpdatedAt !== updatedAt) {
    throw new TypeError("needs-checking cursor is invalid");
  }
  return { updatedAt, operationId: identifier(operationId, "needs-checking cursor operation id") };
}

export class ProviderEffectTargetConflictError extends Error {
  readonly code = "provider_effect_target_conflict";
  /** The unresolved operation that holds the target. The person needs its id to resolve it. */
  readonly operationId: string;

  constructor(operationId: string) {
    super(`A prior provider effect for this exact target is still unresolved (${operationId}). Morrow will not send an overlapping change.`);
    this.name = "ProviderEffectTargetConflictError";
    this.operationId = operationId;
  }
}

export class ProviderEffectTargetScopeUnknownError extends Error {
  readonly code = "provider_effect_target_scope_unknown";
  /** The dispatched record whose target scope is unknown. The person needs its id to resolve it. */
  readonly operationId: string;

  constructor(operationId: string) {
    super(`An earlier dispatched provider effect (${operationId}) predates the current target identity and needs checking before Morrow can send another connector change.`);
    this.name = "ProviderEffectTargetScopeUnknownError";
    this.operationId = operationId;
  }
}

export class ProviderEffectTargetIdentityVersionError extends Error {
  readonly code = "provider_effect_target_identity_replan_required";

  constructor() {
    super("This saved connector plan predates the current target identity and must be prepared again before Morrow can send it.");
    this.name = "ProviderEffectTargetIdentityVersionError";
  }
}

export interface DispatchReservationOptions {
  readonly enforceHistoricalTargetScopeBarrier?: boolean;
  /**
   * What a change saved under an earlier target rule targets under the rule in
   * force now, by operation id. A change whose target can be named this way
   * holds back only that target; one that cannot still holds back every change,
   * because its scope is genuinely unknown.
   */
  readonly historicalTargetIdentities?: ReadonlyMap<string, string | null>;
}

export interface EffectBatchOperationBinding {
  readonly batchId: string;
  readonly childId: string;
  readonly operation: EffectOperationRecord;
}

export interface EffectBatchRevocation {
  readonly schema: "morrow.effect-batch-revocation.v1";
  readonly batchId: string;
  readonly reason: string;
  readonly operations: readonly EffectBatchOperationBinding[];
}

export class ProviderEffectParentAuthorityError extends Error {
  readonly code = "provider_effect_parent_batch_inactive";

  constructor() {
    super("The parent batch no longer authorizes this operation.");
    this.name = "ProviderEffectParentAuthorityError";
  }
}

function identifier(value: unknown, label: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!IDENTIFIER.test(text)) throw new TypeError(`${label} has an invalid format`);
  return text;
}

function digest(value: unknown, label: string): string {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!DIGEST.test(text)) throw new TypeError(`${label} must be a SHA-256 digest`);
  return text;
}

/**
 * A caller may hand over whatever it caught, and a thrown value is not JSON.
 * Recording a failure must never fail on its detail, or the operation would
 * stay dispatching and hold its target although nothing was sent.
 */
function failureDetailDigest(detail: unknown): string {
  if (detail instanceof Error) return sha256Json({ error: `${detail.name}:${detail.message}` });
  try {
    return sha256Json(detail);
  } catch {
    return sha256Text(String(detail));
  }
}

function jsonObject(value: unknown, label: string): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  return structuredClone(value) as JsonObject;
}

function parseJsonObject(value: string, label: string): JsonObject {
  return jsonObject(JSON.parse(value) as unknown, label);
}

function normalizeResultBindingArtifactEnvelope(value: unknown): JsonObject {
  const envelope = jsonObject(value, "result binding artifact envelope");
  if (Object.keys(envelope).sort().join(",") !== "ciphertext,iv,schema,tag"
    || envelope.schema !== "morrow.canvas-result-binding-artifact-envelope.v1") {
    throw new TypeError("result binding artifact envelope is invalid");
  }
  const encoded = (field: "ciphertext" | "iv" | "tag", expectedBytes?: number): string => {
    const text = envelope[field];
    if (typeof text !== "string" || text.length < 2 || text.length > 4_096 || !/^[A-Za-z0-9_-]+$/u.test(text)) {
      throw new TypeError("result binding artifact envelope is invalid");
    }
    const bytes = Buffer.from(text, "base64url");
    if (bytes.toString("base64url") !== text || (expectedBytes !== undefined && bytes.length !== expectedBytes)) {
      throw new TypeError("result binding artifact envelope is invalid");
    }
    return text;
  };
  return {
    schema: envelope.schema,
    ciphertext: encoded("ciphertext"),
    iv: encoded("iv", 12),
    tag: encoded("tag", 16),
  };
}

function parseReadback(value: string | null): FrozenReadbackPlan | null {
  if (!value) return null;
  const parsed = parseJsonObject(value, "readback");
  return {
    tool: identifier(parsed.tool, "readback tool"),
    arguments: jsonObject(parsed.arguments, "readback arguments"),
    expectedDigest: digest(parsed.expectedDigest, "readback expected digest"),
  };
}

function restoreTarget(value: unknown): string {
  const text = typeof value === "string" ? value : "";
  if (!RESTORE_TARGET.test(text)) throw new TypeError("restore point target is invalid");
  return text;
}

/**
 * One exact restore point. Every value is republished through its own validator, so a stored row with
 * a mutated or oversized value cannot be read back as a restore point Morrow would act on.
 */
export function normalizeRestorePoint(value: unknown): EffectRestorePoint {
  const object = jsonObject(value, "restore point");
  if (typeof object.kind !== "string" || !RESTORE_POINT_KINDS.includes(object.kind as EffectRestorePoint["kind"])) {
    throw new TypeError("restore point kind is invalid");
  }
  if (object.kind === "canvas_page_revision") {
    if (Object.keys(object).sort().join(",") !== "courseId,createdRevisionId,kind,pageId,priorRevisionId") {
      throw new TypeError("restore point is invalid");
    }
    return {
      kind: "canvas_page_revision",
      courseId: restoreTarget(object.courseId),
      pageId: restoreTarget(object.pageId),
      priorRevisionId: restoreTarget(object.priorRevisionId),
      createdRevisionId: restoreTarget(object.createdRevisionId),
    };
  }
  if (object.kind === "fields") {
    if (Object.keys(object).sort().join(",") !== "fields,kind,target,tool") {
      throw new TypeError("restore point is invalid");
    }
    const fields = jsonObject(object.fields, "restore point fields");
    const normalizedFields: Record<string, string> = {};
    for (const [field, fieldDigest] of Object.entries(fields)) {
      normalizedFields[identifier(field, "restore point field")] = digest(fieldDigest, "restore point field digest");
    }
    if (Object.keys(normalizedFields).length === 0) throw new TypeError("restore point fields must not be empty");
    return {
      kind: "fields",
      tool: identifier(object.tool, "restore point tool"),
      target: jsonObject(object.target, "restore point target"),
      fields: normalizedFields,
    };
  }
  if (Object.keys(object).sort().join(",") !== "kind,target,tool") {
    throw new TypeError("restore point is invalid");
  }
  return {
    kind: "created_object",
    tool: identifier(object.tool, "restore point tool"),
    target: restoreTarget(object.target),
  };
}

function parseRestorePoint(value: string | null): EffectRestorePoint | null {
  if (!value) return null;
  return normalizeRestorePoint(JSON.parse(value) as unknown);
}

function serializedRestorePoint(value: EffectRestorePoint | undefined): string | null {
  if (value === undefined) return null;
  const json = JSON.stringify(normalizeRestorePoint(value));
  if (Buffer.byteLength(json, "utf8") > RESTORE_POINT_MAX_BYTES) {
    throw new RangeError("restore point is too large");
  }
  return json;
}

function authoritySnapshot(value: unknown): EffectAuthoritySnapshot {
  const object = jsonObject(value, "authority");
  for (const field of ["profileDigest", "actorDigest", "providerPrincipalDigest", "catalogDigest", "targetSetDigest"] as const) {
    digest(object[field], `authority ${field}`);
  }
  const connectionGeneration = object.connectionGeneration;
  if (!Number.isSafeInteger(connectionGeneration) || Number(connectionGeneration) < 0) {
    throw new TypeError("authority connectionGeneration must be a non-negative integer");
  }
  const approvalClass = identifier(object.approvalClass, "authority approval class");
  if (object.aliasTargetDigests !== undefined && !Array.isArray(object.aliasTargetDigests)) {
    throw new TypeError("authority alias target digests must be an array");
  }
  const aliasTargetDigests = Array.isArray(object.aliasTargetDigests)
    ? object.aliasTargetDigests.map((entry) => digest(entry, "authority alias target digest"))
    : undefined;
  const editPolicyDigest = object.editPolicyDigest === undefined
    ? undefined
    : digest(object.editPolicyDigest, "authority edit policy digest");
  const editPolicyRevision = object.editPolicyRevision === undefined
    ? undefined
    : object.editPolicyRevision;
  if (editPolicyDigest === undefined && editPolicyRevision !== undefined) {
    throw new TypeError("authority edit policy revision requires an edit policy digest");
  }
  if (editPolicyDigest !== undefined && (!Number.isSafeInteger(editPolicyRevision) || Number(editPolicyRevision) < 1)) {
    throw new TypeError("authority edit policy revision must be a positive safe integer");
  }
  return {
    profileDigest: String(object.profileDigest),
    actorDigest: String(object.actorDigest),
    providerPrincipalDigest: String(object.providerPrincipalDigest),
    connectionGeneration: Number(connectionGeneration),
    catalogDigest: String(object.catalogDigest),
    approvalClass,
    targetSetDigest: String(object.targetSetDigest),
    ...(aliasTargetDigests && aliasTargetDigests.length ? { aliasTargetDigests } : {}),
    ...(editPolicyDigest ? { editPolicyDigest } : {}),
    ...(editPolicyDigest ? { editPolicyRevision: Number(editPolicyRevision) } : {}),
  };
}

function effectAuthorization(value: unknown): EffectAuthorization {
  if (value === undefined) return { kind: "review" };
  const object = jsonObject(value, "effect authorization");
  if (object.kind === "review") return { kind: "review" };
  if (object.kind !== "edit_scope") throw new TypeError("effect authorization kind is invalid");
  const policyDigest = digest(object.policyDigest, "effect authorization policy digest");
  if (!Number.isSafeInteger(object.policyRevision) || Number(object.policyRevision) < 1) {
    throw new TypeError("effect authorization policy revision must be a positive safe integer");
  }
  return { kind: "edit_scope", policyDigest, policyRevision: Number(object.policyRevision) };
}

/**
 * The complete frozen identity of a caller-supplied source operation. The
 * self-reported requester is display context and is the only plan field that
 * the contract declares non-authoritative.
 */
function sourceIdempotencyPlanDigest(plan: JsonObject): string {
  const { requestedBy: _requestedBy, ...frozenIdentity } = plan;
  return sha256Json(frozenIdentity);
}

function rowRecord(row: EffectRow): EffectOperationRecord {
  const attention = JSON.parse(row.attention_json) as unknown;
  const personCloseCausalSequence = row.person_close_causal_sequence === null
    ? null
    : exactCausalSequence(row.person_close_causal_sequence, "person close causal sequence");
  return {
    schema: "morrow.operation.v1",
    operationId: row.operation_id,
    publicToolName: row.public_tool_name,
    sourceId: row.source_id,
    sourceToolName: row.source_tool_name,
    catalogDigest: row.catalog_digest,
    targetIdentityDigest: row.target_identity_digest,
    targetIdentityVersion: row.target_identity_version,
    requestDigest: row.request_digest,
    forwardedRequestDigest: row.forwarded_request_digest,
    forwardedRequest: parseJsonObject(row.forwarded_request_json, "forwarded request"),
    planDigest: row.plan_digest,
    plan: parseJsonObject(row.plan_json, "plan"),
    sourceOperationId: row.source_operation_id,
    sourceBindingId: row.source_binding_id,
    readback: parseReadback(row.readback_json),
    connectorReadDescriptor: row.connector_read_descriptor_json
      ? parseJsonObject(row.connector_read_descriptor_json, "connector read descriptor")
      : null,
    correctionOf: row.correction_of,
    state: row.state,
    approvalGrantDigest: row.approval_grant_digest,
    approvalExpiresAt: row.approval_expires_at,
    approvalConsumedAt: row.approval_consumed_at,
    effectReceiptId: row.effect_receipt_id,
    dispatchAttempt: row.dispatch_attempt,
    upstreamResultDigest: row.upstream_result_digest,
    sourceResultState: row.source_result_state,
    sourceTaskId: row.source_task_id,
    readbackDigest: row.readback_digest,
    hasResultBindingArtifact: row.result_binding_artifact_json !== null,
    personObservedStateDigest: row.person_observed_state_digest,
    personCloseCausalSequence,
    verificationStatus: row.verification_status,
    verificationEffect: row.verification_effect,
    restorePoint: parseRestorePoint(row.restore_point_json),
    attention: Array.isArray(attention)
      ? attention.filter((entry): entry is string | JsonObject => typeof entry === "string" || isJsonObject(entry))
      : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    terminalAt: row.terminal_at,
  };
}

/**
 * One definition of the operation table. The constructor creates it and the
 * state-constraint migration rebuilds an older table from it, so the CHECK list
 * and the column list can never drift apart.
 */
const EFFECT_OPERATION_COLUMNS = Object.freeze([
  "operation_id", "public_tool_name", "source_id", "source_tool_name", "catalog_digest",
  "target_identity_digest", "target_identity_version", "provider_principal_digest",
  "request_digest", "forwarded_request_digest", "forwarded_request_json", "plan_digest", "plan_json",
  "source_operation_id", "source_binding_id", "readback_json", "connector_read_descriptor_json",
  "correction_of", "state", "approval_grant_digest", "approval_expires_at", "approval_consumed_at",
  "effect_receipt_id", "dispatch_attempt", "upstream_result_digest", "source_result_state",
  "source_task_id", "readback_digest", "result_binding_artifact_json", "person_observed_state_digest", "person_close_causal_sequence", "verification_status",
  "verification_effect", "restore_point_json", "restore_binding_json", "attention_json", "created_at", "updated_at", "terminal_at",
] as const);

interface EffectOperationsTableOptions {
  readonly ifNotExists?: boolean;
  /**
   * Keeps the three columns that older databases added with ALTER TABLE
   * nullable. Rows written before those columns hold NULL, and the
   * historical-target-scope barrier depends on that NULL staying exactly as it
   * is, so a rebuilt legacy table must not tighten them.
   */
  readonly legacyNullableIdentity?: boolean;
}

function effectOperationsTableDdl(name: string, options: EffectOperationsTableOptions = {}): string {
  const identity = options.legacyNullableIdentity ? "TEXT" : "TEXT NOT NULL";
  return `CREATE TABLE ${options.ifNotExists ? "IF NOT EXISTS " : ""}${name} (
        operation_id TEXT PRIMARY KEY,
        public_tool_name TEXT NOT NULL,
        source_id TEXT NOT NULL,
        source_tool_name TEXT NOT NULL,
        catalog_digest TEXT NOT NULL,
        target_identity_digest ${identity},
        target_identity_version ${identity},
        provider_principal_digest ${identity},
        request_digest TEXT NOT NULL,
        forwarded_request_digest TEXT NOT NULL,
        forwarded_request_json TEXT NOT NULL,
        plan_digest TEXT NOT NULL,
        plan_json TEXT NOT NULL,
        source_operation_id TEXT,
        source_binding_id TEXT,
        readback_json TEXT,
        connector_read_descriptor_json TEXT,
        correction_of TEXT,
        state TEXT NOT NULL CHECK(state IN (${EFFECT_OPERATION_STATES.map((state) => `'${state}'`).join(",")})),
        approval_grant_digest TEXT,
        approval_expires_at TEXT,
        approval_consumed_at TEXT,
        effect_receipt_id TEXT,
        dispatch_attempt INTEGER NOT NULL CHECK(dispatch_attempt >= 0 AND dispatch_attempt <= 1),
        upstream_result_digest TEXT,
        source_result_state TEXT,
        source_task_id TEXT,
        readback_digest TEXT,
        result_binding_artifact_json TEXT,
        person_observed_state_digest TEXT,
        person_close_causal_sequence INTEGER CHECK(person_close_causal_sequence >= 1),
        verification_status TEXT CHECK(verification_status IN ('not_requested','unconfirmed','verified','mismatch')),
        verification_effect TEXT CHECK(verification_effect IN ('changed','already_matched','not_applied','diverged')),
        restore_point_json TEXT,
        restore_binding_json TEXT,
        attention_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        terminal_at TEXT
      ) STRICT;`;
}

export class ProviderEffectBroker {
  readonly path: string;
  private readonly database: DatabaseSync;
  private readonly now: () => Date;
  private readonly allocateCausalSequence: CausalSequenceAllocator | null;
  private closed = false;

  constructor(options: ProviderEffectBrokerOptions) {
    const opened = openExactPrivateSqliteDatabase(options.path, "Morrow provider-effect journal", {
      enableForeignKeyConstraints: true,
      enableDoubleQuotedStringLiterals: false,
    });
    this.path = opened.path;
    this.now = options.now ?? (() => new Date());
    this.allocateCausalSequence = options.nextCausalSequence ?? null;
    this.database = opened.database;
    this.database.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = FULL;
      ${this.path === ":memory:" ? "" : "PRAGMA journal_mode = WAL;"}
      ${effectOperationsTableDdl("provider_effect_operations", { ifNotExists: true })}
      CREATE INDEX IF NOT EXISTS provider_effect_operations_recent
        ON provider_effect_operations(created_at DESC, operation_id DESC);
      CREATE INDEX IF NOT EXISTS provider_effect_operations_state
        ON provider_effect_operations(state, updated_at DESC);
    `);
    ensureCausalSequenceTable(this.database);
    this.ensureTargetIdentityColumns();
    this.ensureOperationStateConstraint();
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS provider_effect_batches (
        batch_id TEXT PRIMARY KEY,
        state TEXT NOT NULL CHECK(state IN ('active','revoked')),
        reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision >= 1)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS provider_effect_batch_bindings (
        operation_id TEXT PRIMARY KEY REFERENCES provider_effect_operations(operation_id) ON DELETE CASCADE,
        batch_id TEXT NOT NULL REFERENCES provider_effect_batches(batch_id) ON DELETE CASCADE,
        child_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(batch_id, child_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS provider_effect_batch_bindings_batch
        ON provider_effect_batch_bindings(batch_id, child_id);
      DROP INDEX IF EXISTS provider_effect_operations_target_state;
      CREATE INDEX IF NOT EXISTS provider_effect_operations_target_state
        ON provider_effect_operations(target_identity_digest, state);
      CREATE INDEX IF NOT EXISTS provider_effect_operations_historical_target_scope
        ON provider_effect_operations(target_identity_version, dispatch_attempt, state);
    `);
    this.recoverInterrupted();
  }

  private ensureTargetIdentityColumns(): void {
    const columns = this.database.prepare("PRAGMA table_info(provider_effect_operations)")
      .all() as { name: string }[];
    const names = new Set(columns.map((column) => column.name));
    if (!names.has("target_identity_digest")) {
      this.database.exec("ALTER TABLE provider_effect_operations ADD COLUMN target_identity_digest TEXT");
    }
    if (!names.has("target_identity_version")) {
      // Historical rows must stay unversioned. Their raw provider scope was not
      // retained, so a v3 target identity cannot be reconstructed safely.
      this.database.exec("ALTER TABLE provider_effect_operations ADD COLUMN target_identity_version TEXT");
    }
    if (!names.has("provider_principal_digest")) {
      this.database.exec("ALTER TABLE provider_effect_operations ADD COLUMN provider_principal_digest TEXT");
    }
    if (!names.has("connector_read_descriptor_json")) {
      // A record written before this column has no retained read comparator. It
      // stays unresolved; nothing is reconstructed for it.
      this.database.exec("ALTER TABLE provider_effect_operations ADD COLUMN connector_read_descriptor_json TEXT");
    }
    if (!names.has("person_observed_state_digest")) {
      this.database.exec("ALTER TABLE provider_effect_operations ADD COLUMN person_observed_state_digest TEXT");
    }
    if (!names.has("result_binding_artifact_json")) {
      this.database.exec("ALTER TABLE provider_effect_operations ADD COLUMN result_binding_artifact_json TEXT");
    }
    if (!names.has("person_close_causal_sequence")) {
      this.database.exec("ALTER TABLE provider_effect_operations ADD COLUMN person_close_causal_sequence INTEGER CHECK(person_close_causal_sequence >= 1)");
    }
    if (!names.has("verification_effect")) {
      // A record written before this column names no write effect. Its readback
      // verdict alone stays true, so nothing is reconstructed.
      this.database.exec("ALTER TABLE provider_effect_operations ADD COLUMN verification_effect TEXT CHECK(verification_effect IN ('changed','already_matched','not_applied','diverged'))");
    }
    if (!names.has("restore_point_json")) {
      // A record written before restore points existed cannot be restored in one
      // click. Nothing is reconstructed for it; its correction path stays.
      this.database.exec("ALTER TABLE provider_effect_operations ADD COLUMN restore_point_json TEXT");
    }
    if (!names.has("restore_binding_json")) {
      this.database.exec("ALTER TABLE provider_effect_operations ADD COLUMN restore_binding_json TEXT");
    }
    const legacy = this.database.prepare(`
      SELECT operation_id, plan_json FROM provider_effect_operations
      WHERE provider_principal_digest IS NULL
    `).all() as { operation_id: string; plan_json: string }[];
    const update = this.database.prepare(`
      UPDATE provider_effect_operations SET provider_principal_digest=? WHERE operation_id=?
    `);
    for (const row of legacy) {
      try {
        const plan = parseJsonObject(row.plan_json, "legacy plan");
        const authority = authoritySnapshot(plan.authority);
        update.run(authority.providerPrincipalDigest, row.operation_id);
      } catch {
        // A legacy record without an intact authority remains conservatively unresolved.
      }
    }
  }

  /**
   * SQLite keeps a CHECK constraint inside the table definition, so a database
   * written before closed_by_person, or before the mismatch readback outcome,
   * existed would refuse the new value. The table is rebuilt once from the
   * single definition above. Every row is copied column for column, so an
   * existing record keeps its state, its receipts and its attention; the only
   * change is that the new values are now allowed.
   */
  private ensureOperationStateConstraint(): void {
    const table = this.database.prepare(`
      SELECT sql FROM sqlite_master WHERE type='table' AND name='provider_effect_operations'
    `).get() as { sql: string } | undefined;
    if (!table || (table.sql.includes("'closed_by_person'") && table.sql.includes("'mismatch'"))) return;
    const columns = EFFECT_OPERATION_COLUMNS.join(", ");
    const legacyNullableIdentity = !/\btarget_identity_digest TEXT NOT NULL\b/u.test(table.sql);
    this.transaction(() => {
      this.database.exec(effectOperationsTableDdl("provider_effect_operations_next", { legacyNullableIdentity }));
      this.database.exec(`
        INSERT INTO provider_effect_operations_next(${columns})
        SELECT ${columns} FROM provider_effect_operations;
        DROP TABLE provider_effect_operations;
        ALTER TABLE provider_effect_operations_next RENAME TO provider_effect_operations;
        CREATE INDEX IF NOT EXISTS provider_effect_operations_recent
          ON provider_effect_operations(created_at DESC, operation_id DESC);
        CREATE INDEX IF NOT EXISTS provider_effect_operations_state
          ON provider_effect_operations(state, updated_at DESC);
      `);
    });
  }

  private instant(): string {
    return this.now().toISOString();
  }

  private nextCausalSequence(): number {
    return this.allocateCausalSequence
      ? exactCausalSequence(this.allocateCausalSequence(), "Morrow causal sequence")
      : nextDurableCausalSequence(this.database);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("provider effect broker is closed");
  }

  private transaction<T>(work: () => T): T {
    this.assertOpen();
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const value = work();
      this.database.exec("COMMIT");
      return value;
    } catch (error) {
      try { this.database.exec("ROLLBACK"); } catch { /* preserve original failure */ }
      throw error;
    }
  }

  private recoverInterrupted(): void {
    const now = this.instant();
    this.transaction(() => {
      const needsBarrier = this.database.prepare(`
        SELECT 1 AS present FROM provider_effect_operations
        WHERE state='dispatching'
          OR (state IN (${TARGET_HOLDING_STATES}) AND person_close_causal_sequence IS NULL)
        LIMIT 1
      `).get() as { present: number } | undefined;
      const causalSequence = needsBarrier ? this.nextCausalSequence() : null;
      this.database.prepare(`
        UPDATE provider_effect_operations
        SET state='applied_or_unknown', person_close_causal_sequence=?, attention_json=?, updated_at=?, terminal_at=?
        WHERE state='dispatching'
      `).run(causalSequence, JSON.stringify(["process_restart_after_dispatch"]), now, now);
      if (causalSequence !== null) {
        // Older unresolved records have no comparable read marker. Give them a
        // conservative restart barrier so only a later delivered read can close.
        this.database.prepare(`
          UPDATE provider_effect_operations
          SET person_close_causal_sequence=?
          WHERE state IN (${TARGET_HOLDING_STATES}) AND person_close_causal_sequence IS NULL
        `).run(causalSequence);
      }
      this.database.prepare(`
        UPDATE provider_effect_operations
        SET state='cancelled', attention_json=?, updated_at=?, terminal_at=?
        WHERE state='awaiting_approval' AND approval_expires_at < ?
      `).run(JSON.stringify(["approval_expired"]), now, now, now);
    });
  }

  create(input: CreateEffectOperationInput): EffectOperationRecord {
    const request = jsonObject(input.request, "request");
    const forwardedRequest = jsonObject(input.forwardedRequest, "forwarded request");
    const readback = input.readback
      ? {
          tool: identifier(input.readback.tool, "readback tool"),
          arguments: jsonObject(input.readback.arguments, "readback arguments"),
          expectedDigest: digest(input.readback.expectedDigest, "readback expected digest"),
        }
      : null;
    const now = this.instant();
    const expiry = new Date(this.now().getTime() + Math.max(60_000, Math.min(input.approvalTtlMs ?? 15 * 60_000, 24 * 60 * 60_000))).toISOString();
    const publicToolName = identifier(input.publicToolName, "public tool name");
    const sourceId = identifier(input.sourceId, "source id");
    const sourceToolName = identifier(input.sourceToolName, "source tool name");
    const catalogDigest = digest(input.catalogDigest, "catalog digest");
    const authority = authoritySnapshot(input.authority);
    const authorization = effectAuthorization(input.authorization);
    if (authority.catalogDigest !== catalogDigest) throw new Error("authority catalog digest does not match the operation catalog");
    if (authorization.kind === "edit_scope" && (
      authority.editPolicyDigest !== authorization.policyDigest
      || authority.editPolicyRevision !== authorization.policyRevision
    )) {
      throw new Error("edit authorization does not match the frozen authority");
    }
    const sourceOperationId = input.sourceOperationId
      ? identifier(input.sourceOperationId, "source operation id")
      : null;
    // A plan field, not an authority field: naming the requester must not move
    // the frozen authority digest or the target-conflict identity.
    const requestedBy = normalizeRequestedBy(input.requestedBy);
    const plan: JsonObject = {
      schema: "morrow.plan.v1",
      tool: publicToolName,
      source: sourceId,
      sourceTool: sourceToolName,
      catalogDigest,
      authority,
      authorization,
      arguments: request,
      orderedChildren: [{ sequence: 1, tool: sourceToolName, targetDigest: authority.targetSetDigest }],
      changedFields: Object.keys(request).filter((field) => field !== "_morrow").sort(),
      preservedFields: ["all_unspecified_fields"],
      targetSet: { count: 1, digest: authority.targetSetDigest },
      risk: { approvalClass: authority.approvalClass },
      requestCost: { providerRequests: readback ? 2 : 1 },
      ...(input.sourceBindingId ? { sourceBindingId: identifier(input.sourceBindingId, "source binding id") } : {}),
      ...(readback ? { readback } : {}),
      // Morrow reverses nothing on its own. The one correction route is a new
      // operation with its own plan and its own approval.
      undo: { automatic: false, correction: "separately_approved_operation" },
      ...(input.correctionOf ? { correctionOf: identifier(input.correctionOf, "correction operation id") } : {}),
      ...(requestedBy ? { requestedBy } : {}),
    };
    const operationId = `op:${randomUUID()}`;
    const planDigest = sha256Json(plan);
    const approvalGrantDigest = authorization.kind === "edit_scope"
      ? sha256Json({
          operationId,
          planDigest,
          authority,
          authorization,
          approvalExpiresAt: expiry,
          nonce: randomBytes(32).toString("base64url"),
        })
      : null;
    const initialState: EffectOperationState = authorization.kind === "edit_scope" ? "approved" : "awaiting_approval";
    return this.transaction(() => {
      if (sourceOperationId) {
        const existing = this.database.prepare(`
          SELECT * FROM provider_effect_operations WHERE source_operation_id=?
          ORDER BY created_at ASC LIMIT 1
        `).get(sourceOperationId) as EffectRow | undefined;
        if (existing) {
          const record = rowRecord(existing);
          if (sourceIdempotencyPlanDigest(record.plan) !== sourceIdempotencyPlanDigest(plan)) {
            throw new Error("source operation identity is already bound to a different frozen plan");
          }
          return record;
        }
      }
      this.database.prepare(`
        INSERT INTO provider_effect_operations(
          operation_id, public_tool_name, source_id, source_tool_name, catalog_digest,
          target_identity_digest, target_identity_version, provider_principal_digest,
          request_digest, forwarded_request_digest, forwarded_request_json, plan_digest, plan_json,
          source_operation_id, source_binding_id, readback_json, correction_of,
          state, approval_grant_digest, approval_expires_at, dispatch_attempt, verification_status,
          attention_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'not_requested', ?, ?, ?)
      `).run(
        operationId,
        publicToolName,
        sourceId,
        sourceToolName,
        catalogDigest,
        authority.targetSetDigest,
        EFFECT_TARGET_IDENTITY_VERSION,
        authority.providerPrincipalDigest,
        sha256Json(request),
        sha256Json(forwardedRequest),
        JSON.stringify(forwardedRequest),
        planDigest,
        JSON.stringify(plan),
        sourceOperationId,
        input.sourceBindingId ? identifier(input.sourceBindingId, "source binding id") : null,
        readback ? JSON.stringify(readback) : null,
        input.correctionOf ? identifier(input.correctionOf, "correction operation id") : null,
        initialState,
        approvalGrantDigest,
        expiry,
        JSON.stringify(input.attention ?? []),
        now,
        now,
      );
      this.database.prepare(`
        UPDATE provider_effect_operations SET verification_status=? WHERE operation_id=?
      `).run(readback ? "unconfirmed" : "not_requested", operationId);
      return this.get(operationId);
    });
  }

  get(operationIdValue: string): EffectOperationRecord {
    this.assertOpen();
    const operationId = identifier(operationIdValue, "operation id");
    const row = this.database.prepare("SELECT * FROM provider_effect_operations WHERE operation_id=?")
      .get(operationId) as EffectRow | undefined;
    if (!row) throw new Error("provider effect operation does not exist");
    return rowRecord(row);
  }

  list(limitValue = 50): readonly EffectOperationRecord[] {
    return this.listPage({ limit: limitValue }).operations;
  }

  /**
   * The sent changes a person can check again: newest first, capped like any
   * list. The predicate matches `stats().needsCheckingCount` exactly, so the
   * list and the count always describe the same set.
   */
  listNeedsChecking(limitValue = 20): readonly EffectOperationRecord[] {
    return this.listNeedsCheckingPage({ limit: limitValue }).operations;
  }

  /**
   * One page of the sent changes a sweep can check. The cursor is
   * `(updated_at, operation_id)`, so a sweep that settles rows as it goes (each
   * settled row moves to a newer `updated_at`) still reaches every row that was
   * unresolved when it started, however many there are.
   */
  listNeedsCheckingPage(input: { readonly limit?: number; readonly cursor?: string } = {}): EffectOperationListPage {
    this.assertOpen();
    const limitValue = input.limit ?? 20;
    const limit = Math.max(1, Math.min(Math.trunc(limitValue), 200));
    if (!Number.isFinite(limitValue)) throw new TypeError("needs-checking limit must be finite");
    const cursor = input.cursor === undefined ? null : parseNeedsCheckingCursor(input.cursor);
    const rows = (cursor
      ? this.database.prepare(`
          SELECT * FROM provider_effect_operations
          WHERE dispatch_attempt > 0 AND state IN ('awaiting_verification','applied_or_unknown')
            AND (updated_at < ? OR (updated_at = ? AND operation_id < ?))
          ORDER BY updated_at DESC, operation_id DESC LIMIT ?
        `).all(cursor.updatedAt, cursor.updatedAt, cursor.operationId, limit + 1)
      : this.database.prepare(`
          SELECT * FROM provider_effect_operations
          WHERE dispatch_attempt > 0 AND state IN ('awaiting_verification','applied_or_unknown')
          ORDER BY updated_at DESC, operation_id DESC LIMIT ?
        `).all(limit + 1)) as unknown as EffectRow[];
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      operations: page.map(rowRecord),
      nextCursor: hasMore && page.length ? encodeNeedsCheckingCursor(page[page.length - 1]!) : null,
      hasMore,
    };
  }

  listPage(input: { readonly limit?: number; readonly cursor?: string } = {}): EffectOperationListPage {
    this.assertOpen();
    const limitValue = input.limit ?? 50;
    const limit = Math.max(1, Math.min(Math.trunc(limitValue), 200));
    if (!Number.isFinite(limitValue)) throw new TypeError("operation list limit must be finite");
    const cursor = input.cursor === undefined ? null : parseOperationListCursor(input.cursor);
    const rows = (cursor
      ? this.database.prepare(`
          SELECT * FROM provider_effect_operations
          WHERE created_at < ? OR (created_at = ? AND operation_id < ?)
          ORDER BY created_at DESC, operation_id DESC LIMIT ?
        `).all(cursor.createdAt, cursor.createdAt, cursor.operationId, limit + 1)
      : this.database.prepare(`
          SELECT * FROM provider_effect_operations
          ORDER BY created_at DESC, operation_id DESC LIMIT ?
        `).all(limit + 1)) as unknown as EffectRow[];
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      operations: page.map(rowRecord),
      nextCursor: hasMore && page.length ? encodeOperationListCursor(page[page.length - 1]!) : null,
      hasMore,
    };
  }

  stats(): EffectOperationStats {
    this.assertOpen();
    const row = this.database.prepare(`
      SELECT
        COUNT(*) AS total_operation_count,
        SUM(CASE WHEN state NOT IN ('verified','failed','cancelled','closed_by_person') THEN 1 ELSE 0 END) AS unresolved_operation_count,
        SUM(CASE WHEN state='applied_or_unknown' THEN 1 ELSE 0 END) AS applied_or_unknown_count,
        SUM(CASE WHEN dispatch_attempt > 0 AND state IN ('awaiting_verification','applied_or_unknown') THEN 1 ELSE 0 END) AS needs_checking_count,
        SUM(CASE WHEN state='dispatching' THEN 1 ELSE 0 END) AS dispatching_count
      FROM provider_effect_operations
    `).get() as {
      total_operation_count: number;
      unresolved_operation_count: number | null;
      applied_or_unknown_count: number | null;
      needs_checking_count: number | null;
      dispatching_count: number | null;
    };
    return {
      totalOperationCount: Number(row.total_operation_count),
      unresolvedOperationCount: Number(row.unresolved_operation_count || 0),
      appliedOrUnknownCount: Number(row.applied_or_unknown_count || 0),
      dispatchingCount: Number(row.dispatching_count || 0),
      needsCheckingCount: Number(row.needs_checking_count || 0),
    };
  }

  hasActiveOperations(): boolean {
    this.assertOpen();
    const row = this.database.prepare(`
      SELECT 1 FROM provider_effect_operations
      WHERE state='dispatching' LIMIT 1
    `).get();
    return row !== undefined;
  }

  /** Creates the durable parent authority before any operation in a write batch can be exposed. */
  registerBatch(batchIdValue: string): "active" | "revoked" {
    const batchId = identifier(batchIdValue, "batch id");
    const now = this.instant();
    return this.transaction(() => {
      this.database.prepare(`
        INSERT OR IGNORE INTO provider_effect_batches(
          batch_id, state, reason, created_at, updated_at, revision
        ) VALUES (?, 'active', NULL, ?, ?, 1)
      `).run(batchId, now, now);
      const row = this.database.prepare(`
        SELECT state FROM provider_effect_batches WHERE batch_id=?
      `).get(batchId) as { state: "active" | "revoked" } | undefined;
      if (!row) throw new Error("effect batch authority was not created");
      return row.state;
    });
  }

  /** Binds one exact child to one effect. A revoked parent cancels an unsent legacy effect immediately. */
  bindBatchOperation(
    batchIdValue: string,
    childIdValue: string,
    operationIdValue: string,
  ): EffectBatchOperationBinding {
    const batchId = identifier(batchIdValue, "batch id");
    const childId = identifier(childIdValue, "batch child id");
    const operationId = identifier(operationIdValue, "operation id");
    const now = this.instant();
    return this.transaction(() => {
      const parent = this.database.prepare(`
        SELECT state, reason FROM provider_effect_batches WHERE batch_id=?
      `).get(batchId) as { state: "active" | "revoked"; reason: string | null } | undefined;
      if (!parent) throw new Error("effect batch authority does not exist");
      this.get(operationId);
      const existing = this.database.prepare(`
        SELECT batch_id, child_id FROM provider_effect_batch_bindings WHERE operation_id=?
      `).get(operationId) as { batch_id: string; child_id: string } | undefined;
      if (existing && (existing.batch_id !== batchId || existing.child_id !== childId)) {
        throw new Error("effect operation is already bound to another batch child");
      }
      this.database.prepare(`
        INSERT OR IGNORE INTO provider_effect_batch_bindings(
          operation_id, batch_id, child_id, created_at
        ) VALUES (?, ?, ?, ?)
      `).run(operationId, batchId, childId, now);
      if (parent.state === "revoked") {
        this.database.prepare(`
          UPDATE provider_effect_operations
          SET state='cancelled', attention_json=?, updated_at=?, terminal_at=?
          WHERE operation_id=? AND state IN ('awaiting_approval','approved')
        `).run(JSON.stringify([parent.reason || "parent_batch_inactive"]), now, now, operationId);
      }
      return { batchId, childId, operation: this.get(operationId) };
    });
  }

  /**
   * Revokes the complete parent chain in the same transaction used by dispatch reservation.
   * A reservation that wins first remains visible through dispatchAttempt; every unsent effect is cancelled.
   */
  revokeBatch(batchIdValue: string, reasonValue = "parent_batch_inactive"): EffectBatchRevocation {
    const batchId = identifier(batchIdValue, "batch id");
    const reason = identifier(reasonValue, "batch revocation reason");
    const now = this.instant();
    return this.transaction(() => {
      this.database.prepare(`
        INSERT OR IGNORE INTO provider_effect_batches(
          batch_id, state, reason, created_at, updated_at, revision
        ) VALUES (?, 'revoked', ?, ?, ?, 1)
      `).run(batchId, reason, now, now);
      this.database.prepare(`
        UPDATE provider_effect_batches
        SET state='revoked', reason=COALESCE(reason, ?), updated_at=?, revision=revision+1
        WHERE batch_id=? AND state='active'
      `).run(reason, now, batchId);
      this.database.prepare(`
        UPDATE provider_effect_operations
        SET state='cancelled', attention_json=?, updated_at=?, terminal_at=?
        WHERE operation_id IN (
          SELECT operation_id FROM provider_effect_batch_bindings WHERE batch_id=?
        ) AND state IN ('awaiting_approval','approved')
      `).run(JSON.stringify([reason]), now, now, batchId);
      const rows = this.database.prepare(`
        SELECT binding.child_id, operation.*
        FROM provider_effect_batch_bindings AS binding
        JOIN provider_effect_operations AS operation ON operation.operation_id=binding.operation_id
        WHERE binding.batch_id=? ORDER BY binding.child_id ASC
      `).all(batchId) as unknown as (EffectRow & { child_id: string })[];
      return {
        schema: "morrow.effect-batch-revocation.v1",
        batchId,
        reason,
        operations: rows.map((row) => ({ batchId, childId: row.child_id, operation: rowRecord(row) })),
      };
    });
  }

  approve(operationIdValue: string): EffectOperationRecord {
    const operationId = identifier(operationIdValue, "operation id");
    const now = this.instant();
    return this.transaction(() => {
      const current = this.get(operationId);
      if (current.state !== "awaiting_approval") {
        throw new Error(`operation cannot be approved from ${current.state}`);
      }
      if (!current.approvalExpiresAt || current.approvalExpiresAt <= now) {
        this.database.prepare(`
          UPDATE provider_effect_operations
          SET state='cancelled', attention_json=?, updated_at=?, terminal_at=? WHERE operation_id=?
        `).run(JSON.stringify(["approval_expired"]), now, now, operationId);
        return this.get(operationId);
      }
      const grantDigest = sha256Json({
        operationId,
        planDigest: current.planDigest,
        authority: current.plan.authority,
        approvalExpiresAt: current.approvalExpiresAt,
        nonce: randomBytes(32).toString("base64url"),
      });
      this.database.prepare(`
        UPDATE provider_effect_operations
        SET state='approved', approval_grant_digest=?, updated_at=? WHERE operation_id=?
      `).run(grantDigest, now, operationId);
      return this.get(operationId);
    });
  }

  /** Approve a reviewed group at one instant, committing every grant or none. */
  approveAll(operationIdValues: readonly string[]): readonly EffectOperationRecord[] {
    const operationIds = operationIdValues.map((value) => identifier(value, "operation id"));
    if (operationIds.length === 0 || new Set(operationIds).size !== operationIds.length) {
      throw new Error("approval group must contain distinct operations");
    }
    return this.transaction(() => {
      // Read the clock after taking the write lock. A lock wait must not extend
      // an expired preview, and every child shares the same approval instant.
      const now = this.instant();
      const operations = operationIds.map((operationId) => this.get(operationId));
      for (const current of operations) {
        if (current.state !== "awaiting_approval") {
          throw new Error(`operation cannot be approved from ${current.state}`);
        }
        if (!current.approvalExpiresAt || current.approvalExpiresAt <= now) {
          throw new Error("batch approval preview expired");
        }
      }
      for (const current of operations) {
        const grantDigest = sha256Json({
          operationId: current.operationId,
          planDigest: current.planDigest,
          authority: current.plan.authority,
          approvalExpiresAt: current.approvalExpiresAt,
          nonce: randomBytes(32).toString("base64url"),
        });
        this.database.prepare(`
          UPDATE provider_effect_operations
          SET state='approved', approval_grant_digest=?, updated_at=? WHERE operation_id=?
        `).run(grantDigest, now, current.operationId);
      }
      return operationIds.map((operationId) => this.get(operationId));
    });
  }

  /**
   * Saved changes still holding a target that were named under an earlier target
   * rule. The caller names what each one targets under the rule in force now, so
   * one of them holds back only its own target.
   */
  historicalTargetHolders(): readonly EffectOperationRecord[] {
    const rows = this.database.prepare(`
      SELECT operation_id FROM provider_effect_operations
      WHERE dispatch_attempt>0
        AND state IN (${TARGET_HOLDING_STATES})
        AND (target_identity_version IS NULL OR target_identity_version<>?)
    `).all(EFFECT_TARGET_IDENTITY_VERSION) as { operation_id: string }[];
    return rows.map((row) => this.get(row.operation_id));
  }

  cancel(operationIdValue: string): EffectOperationRecord {
    const operationId = identifier(operationIdValue, "operation id");
    const now = this.instant();
    return this.transaction(() => {
      const current = this.get(operationId);
      if (!["awaiting_approval", "approved"].includes(current.state)) {
        throw new Error(`operation cannot be cancelled from ${current.state}`);
      }
      this.database.prepare(`
        UPDATE provider_effect_operations
        SET state='cancelled', attention_json=?, updated_at=?, terminal_at=? WHERE operation_id=?
      `).run(JSON.stringify(["cancelled_before_dispatch"]), now, now, operationId);
      return this.get(operationId);
    });
  }

  recordTargetConflict(
    operationIdValue: string,
    reason: "provider_effect_target_conflict" | "provider_effect_target_scope_unknown" = "provider_effect_target_conflict",
  ): EffectOperationRecord {
    const operationId = identifier(operationIdValue, "operation id");
    return this.transaction(() => {
      const current = this.get(operationId);
      if (current.state !== "approved" || current.dispatchAttempt !== 0 || current.attention.includes(reason)) return current;
      this.database.prepare(`
        UPDATE provider_effect_operations
        SET attention_json=?, updated_at=? WHERE operation_id=?
      `).run(JSON.stringify([...current.attention, reason]), this.instant(), operationId);
      return this.get(operationId);
    });
  }

  /**
   * The unresolved change that holds this operation's target now, or null. It
   * only reads; `reserveDispatch` still decides inside its own transaction.
   */
  targetHolder(operationIdValue: string): string | null {
    this.assertOpen();
    const operationId = identifier(operationIdValue, "operation id");
    return this.currentTargetHolder(operationId, authoritySnapshot(this.get(operationId).plan.authority));
  }

  private currentTargetHolder(operationId: string, authority: EffectAuthoritySnapshot): string | null {
    const targetDigests = [authority.targetSetDigest, ...(authority.aliasTargetDigests ?? [])];
    const conflict = this.database.prepare(`
      SELECT operation_id FROM provider_effect_operations
      WHERE operation_id<>?
        AND target_identity_digest IN (${targetDigests.map(() => "?").join(", ")})
        AND state IN (${TARGET_HOLDING_STATES})
      LIMIT 1
    `).get(
      operationId,
      ...targetDigests,
    ) as { operation_id: string } | undefined;
    return conflict?.operation_id ?? null;
  }

  reserveDispatch(
    operationIdValue: string,
    currentAuthorityValue?: EffectAuthoritySnapshot,
    options: DispatchReservationOptions = {},
  ): EffectOperationRecord {
    const operationId = identifier(operationIdValue, "operation id");
    const now = this.instant();
    return this.transaction(() => {
      const current = this.get(operationId);
      if (current.state !== "approved" || !current.approvalGrantDigest) {
        throw new Error(`operation cannot dispatch from ${current.state}`);
      }
      const parent = this.database.prepare(`
        SELECT batch.state
        FROM provider_effect_batch_bindings AS binding
        JOIN provider_effect_batches AS batch ON batch.batch_id=binding.batch_id
        WHERE binding.operation_id=?
      `).get(operationId) as { state: "active" | "revoked" } | undefined;
      if (parent && parent.state !== "active") throw new ProviderEffectParentAuthorityError();
      const frozenAuthority = authoritySnapshot(current.plan.authority);
      const currentAuthority = authoritySnapshot(currentAuthorityValue || frozenAuthority);
      if (sha256Json(currentAuthority) !== sha256Json(frozenAuthority)) {
        throw new Error("operation authority changed after approval");
      }
      if (!current.approvalExpiresAt || current.approvalExpiresAt <= now) {
        this.database.prepare(`
          UPDATE provider_effect_operations
          SET state='cancelled', attention_json=?, updated_at=?, terminal_at=? WHERE operation_id=?
        `).run(JSON.stringify(["approval_expired_before_dispatch"]), now, now, operationId);
        return this.get(operationId);
      }
      if (options.enforceHistoricalTargetScopeBarrier && current.targetIdentityVersion !== EFFECT_TARGET_IDENTITY_VERSION) {
        throw new ProviderEffectTargetIdentityVersionError();
      }
      if (options.enforceHistoricalTargetScopeBarrier && current.targetIdentityVersion === EFFECT_TARGET_IDENTITY_VERSION) {
        // A pre-v5 holder is named by its slug digest while a resolved operation carries that slug
        // only in its aliases, so the barrier must check every digest this operation locks, not
        // just the primary one.
        const targetDigests = [frozenAuthority.targetSetDigest, ...(frozenAuthority.aliasTargetDigests ?? [])];
        const historical = this.database.prepare(`
          SELECT operation_id FROM provider_effect_operations
          WHERE operation_id<>?
            AND dispatch_attempt>0
            AND state IN (${TARGET_HOLDING_STATES})
            AND (target_identity_version IS NULL OR target_identity_version<>?)
        `).all(operationId, EFFECT_TARGET_IDENTITY_VERSION) as { operation_id: string }[];
        for (const row of historical) {
          const named = options.historicalTargetIdentities?.get(row.operation_id);
          if (named === undefined || named === null) throw new ProviderEffectTargetScopeUnknownError(row.operation_id);
          if (named !== null && named !== undefined && targetDigests.includes(named)) throw new ProviderEffectTargetConflictError(row.operation_id);
        }
      }
      const conflict = this.currentTargetHolder(operationId, frozenAuthority);
      if (conflict) throw new ProviderEffectTargetConflictError(conflict);
      if (current.dispatchAttempt !== 0) throw new Error("operation already has a dispatch attempt");
      const receipt = `effect:${randomUUID()}`;
      this.database.prepare(`
        UPDATE provider_effect_operations
        SET state='dispatching', effect_receipt_id=?, dispatch_attempt=1,
            approval_consumed_at=?, attention_json='[]', updated_at=? WHERE operation_id=?
      `).run(receipt, now, now, operationId);
      return this.get(operationId);
    });
  }

  settleResponse(operationIdValue: string, input: {
    readonly upstreamResultDigest: string;
    readonly sourceResultState?: string;
    readonly sourceTaskId?: string;
    readonly innerApprovalRequired?: boolean;
  }): EffectOperationRecord {
    const operationId = identifier(operationIdValue, "operation id");
    const now = this.instant();
    return this.transaction(() => {
      const current = this.get(operationId);
      if (current.state !== "dispatching") throw new Error(`operation cannot settle from ${current.state}`);
      const innerApproval = input.innerApprovalRequired === true;
      const state: EffectOperationState = innerApproval ? "awaiting_inner_approval" : "awaiting_verification";
      const causalSequence = innerApproval ? null : this.nextCausalSequence();
      this.database.prepare(`
        UPDATE provider_effect_operations
        SET state=?, person_close_causal_sequence=?, upstream_result_digest=?, source_result_state=?, source_task_id=?,
            attention_json=?, updated_at=? WHERE operation_id=?
      `).run(
        state,
        causalSequence,
        digest(input.upstreamResultDigest, "upstream result digest"),
        input.sourceResultState?.slice(0, 120) || null,
        input.sourceTaskId ? identifier(input.sourceTaskId, "source task id") : null,
        JSON.stringify(innerApproval ? ["inner_approval_required"] : ["fresh_readback_required"]),
        now,
        operationId,
      );
      return this.get(operationId);
    });
  }

  settleInnerApproval(
    operationIdValue: string,
    outcome: "ready_for_readback" | "failed_no_effect" | "effect_unknown",
  ): EffectOperationRecord {
    const operationId = identifier(operationIdValue, "operation id");
    const now = this.instant();
    return this.transaction(() => {
      const current = this.get(operationId);
      if (current.state !== "awaiting_inner_approval") {
        throw new Error(`inner operation cannot settle from ${current.state}`);
      }
      const state: EffectOperationState = outcome === "ready_for_readback"
        ? "awaiting_verification"
        : outcome === "failed_no_effect"
          ? "failed"
          : "applied_or_unknown";
      const attention = outcome === "ready_for_readback"
        ? ["fresh_readback_required"]
        : outcome === "failed_no_effect"
          ? ["inner_operation_failed_without_effect"]
          : ["inner_operation_effect_unknown"];
      const causalSequence = outcome === "failed_no_effect" ? null : this.nextCausalSequence();
      this.database.prepare(`
        UPDATE provider_effect_operations
        SET state=?, person_close_causal_sequence=?, attention_json=?, updated_at=?, terminal_at=? WHERE operation_id=?
      `).run(
        state,
        causalSequence,
        JSON.stringify(attention),
        now,
        state === "awaiting_verification" ? null : now,
        operationId,
      );
      return this.get(operationId);
    });
  }

  /**
   * `reason` is Morrow's own name for the refusal, when the source stated one. It
   * is a closed Morrow token carrying no course or learner content, so it is kept
   * beside the other attention codes: without it a person is told a change failed
   * and never told what to correct.
   */
  settleFailure(
    operationIdValue: string,
    detail: unknown,
    mayHaveApplied: boolean,
    reason?: string,
    providerStatus?: string,
  ): EffectOperationRecord {
    const operationId = identifier(operationIdValue, "operation id");
    const now = this.instant();
    const named = typeof reason === "string" && /^[a-z][a-z0-9_]{0,99}$/u.test(reason) ? reason : null;
    const status = typeof providerStatus === "string" && /^provider_status_[1-5][0-9][0-9]$/u.test(providerStatus) ? providerStatus : null;
    return this.transaction(() => {
      const current = this.get(operationId);
      if (current.state !== "dispatching") throw new Error(`operation cannot fail from ${current.state}`);
      const state: EffectOperationState = mayHaveApplied ? "applied_or_unknown" : "failed";
      const causalSequence = mayHaveApplied ? this.nextCausalSequence() : null;
      const attention = [
        mayHaveApplied ? "provider_effect_may_have_landed" : "dispatch_failed_before_send",
        ...(named ? [named] : []),
        ...(status ? [status] : []),
        failureDetailDigest(detail),
      ];
      this.database.prepare(`
        UPDATE provider_effect_operations
        SET state=?, person_close_causal_sequence=?, attention_json=?, updated_at=?, terminal_at=? WHERE operation_id=?
      `).run(state, causalSequence, JSON.stringify(attention), now, now, operationId);
      return this.get(operationId);
    });
  }

  /**
   * Records a caller cancellation after dispatch ownership was reserved but
   * before the source proved that provider I/O could start.
   */
  settleCancelledBeforeSend(operationIdValue: string): EffectOperationRecord {
    const operationId = identifier(operationIdValue, "operation id");
    const now = this.instant();
    return this.transaction(() => {
      const current = this.get(operationId);
      if (current.state !== "dispatching") throw new Error(`operation cannot be cancelled before send from ${current.state}`);
      this.database.prepare(`
        UPDATE provider_effect_operations
        SET state='cancelled', attention_json=?, updated_at=?, terminal_at=? WHERE operation_id=?
      `).run(JSON.stringify(["cancelled_before_dispatch"]), now, now, operationId);
      return this.get(operationId);
    });
  }

  /**
   * Keeps the connector's read-only comparator with the operation record once
   * dispatch is reserved. It is written once and never replaces an existing
   * one. Persisting it before the transport call lets a later process reconcile
   * a response that was lost with the process.
   */
  recordConnectorReadDescriptor(operationIdValue: string, descriptorValue: unknown): EffectOperationRecord {
    const operationId = identifier(operationIdValue, "operation id");
    const descriptor = jsonObject(descriptorValue, "connector read descriptor");
    return this.transaction(() => {
      const current = this.get(operationId);
      if (current.connectorReadDescriptor || current.dispatchAttempt < 1) return current;
      if (current.state !== "dispatching" && !UNRESOLVED_STATES.includes(current.state)) return current;
      this.database.prepare(`
        UPDATE provider_effect_operations
        SET connector_read_descriptor_json=?, updated_at=? WHERE operation_id=?
      `).run(JSON.stringify(descriptor), this.instant(), operationId);
      return this.get(operationId);
    });
  }

  /**
   * Closes one unresolved record because a person checked the saved state
   * themselves. Morrow proves nothing here: the record keeps its unconfirmed
   * verification status and retains the digest of the read the person looked at,
   * so the ending is always readable as "a person checked this", never as
   * "Morrow confirmed this". It sends nothing, and it is the only exit from an
   * unresolved record that does not carry Morrow's own fresh evidence.
   */
  closeAfterPersonCheck(
    operationIdValue: string,
    observedStateDigestValue: string,
    readPreparedCausalSequenceValue: number,
  ): EffectOperationRecord {
    const operationId = identifier(operationIdValue, "operation id");
    const observedStateDigest = digest(observedStateDigestValue, "observed state digest");
    const readPreparedCausalSequence = exactCausalSequence(readPreparedCausalSequenceValue, "read prepare causal sequence");
    const now = this.instant();
    return this.transaction(() => {
      const current = this.get(operationId);
      if (!UNRESOLVED_STATES.includes(current.state)) {
        throw new Error(`operation cannot be closed by a person from ${current.state}`);
      }
      if (!current.personCloseCausalSequence || readPreparedCausalSequence <= current.personCloseCausalSequence) {
        throw new Error("person close requires a read prepared after the effect became unresolved");
      }
      this.database.prepare(`
        UPDATE provider_effect_operations
        SET state='closed_by_person', person_observed_state_digest=?, attention_json=?,
            updated_at=?, terminal_at=? WHERE operation_id=?
      `).run(
        observedStateDigest,
        JSON.stringify(["closed_after_person_checked_saved_state"]),
        now,
        now,
        operationId,
      );
      return this.get(operationId);
    });
  }

  /**
   * Closes one unresolved change that Morrow has no way to read back. Its route
   * states no readable result, so no reading can be required of the person:
   * their own check of the saved state is the only evidence that exists. The
   * caller decides that from the capability itself; a change Morrow can read
   * back goes through `closeAfterPersonCheck` and keeps its reading rule.
   */
  closeWithoutReadableResult(operationIdValue: string, observedStateDigestValue: string): EffectOperationRecord {
    const operationId = identifier(operationIdValue, "operation id");
    const observedStateDigest = digest(observedStateDigestValue, "observed state digest");
    const now = this.instant();
    return this.transaction(() => {
      const current = this.get(operationId);
      if (!UNRESOLVED_STATES.includes(current.state)) {
        throw new Error(`operation cannot be closed by a person from ${current.state}`);
      }

      this.database.prepare(`
        UPDATE provider_effect_operations
        SET state='closed_by_person', person_observed_state_digest=?, attention_json=?,
            updated_at=?, terminal_at=? WHERE operation_id=?
      `).run(
        observedStateDigest,
        JSON.stringify(["closed_after_person_checked_saved_state", "no_readable_provider_result"]),
        now,
        now,
        operationId,
      );
      return this.get(operationId);
    });
  }

  /**
   * Records what a fresh read of the provider showed. A verified read settles the change. A read
   * that proves the provider saved something other than the approved change settles it as
   * failed, so it releases its target and is never reported as merely unchecked. A read Morrow
   * could not compare leaves the change unresolved and holding its target.
   */
  recordReadback(
    operationIdValue: string,
    readbackDigestValue: string,
    outcome: EffectReadbackOutcome,
    resultBindingArtifactEnvelope?: JsonObject,
    effectValue?: EffectVerificationEffect,
    restorePointValue?: EffectRestorePoint,
    restoreBindingEnvelope?: JsonObject,
  ): EffectOperationRecord {
    const operationId = identifier(operationIdValue, "operation id");
    if (!READBACK_OUTCOMES.includes(outcome)) throw new TypeError("readback outcome is invalid");
    const verified = outcome === "verified";
    if (effectValue !== undefined && !VERIFICATION_EFFECTS.includes(effectValue)) {
      throw new TypeError("readback effect is invalid");
    }
    if (effectValue !== undefined && outcome === "unconfirmed") {
      throw new TypeError("a readback effect requires a verified or mismatched readback");
    }
    if (effectValue === "already_matched" || effectValue === "changed") {
      if (outcome !== "verified") throw new TypeError("this readback effect requires a verified readback");
    }
    if (effectValue === "not_applied" || effectValue === "diverged") {
      if (outcome !== "mismatch") throw new TypeError("this readback effect requires a mismatched readback");
    }
    if (resultBindingArtifactEnvelope !== undefined && !verified) {
      throw new Error("a result binding artifact requires verified readback");
    }
    const artifactJson = resultBindingArtifactEnvelope === undefined
      ? null : JSON.stringify(normalizeResultBindingArtifactEnvelope(resultBindingArtifactEnvelope));
    if (artifactJson && Buffer.byteLength(artifactJson, "utf8") > 8 * 1024) {
      throw new RangeError("result binding artifact envelope is too large");
    }
    if (restorePointValue !== undefined && restorePointValue.kind === "fields" && restoreBindingEnvelope === undefined) {
      throw new Error("a field restore point requires an encrypted restore binding");
    }
    if (restoreBindingEnvelope !== undefined && (restorePointValue === undefined || restorePointValue.kind !== "fields")) {
      throw new Error("a restore binding requires a field restore point");
    }
    const restorePointJson = serializedRestorePoint(restorePointValue);
    const restoreBindingJson = restoreBindingEnvelope === undefined
      ? null : JSON.stringify(normalizeResultBindingArtifactEnvelope(restoreBindingEnvelope));
    const now = this.instant();
    return this.transaction(() => {
      const current = this.get(operationId);
      if (!UNRESOLVED_STATES.includes(current.state)) {
        throw new Error(`operation cannot verify from ${current.state}`);
      }
      const state: EffectOperationState = verified ? "verified" : outcome === "mismatch" ? "failed" : current.state;
      // A restore point is written once, at the first readback that carries one. A later check of an
      // unresolved record keeps the point it already has rather than replacing it.
      this.database.prepare(`
        UPDATE provider_effect_operations
        SET state=?, readback_digest=?, result_binding_artifact_json=?, verification_status=?, verification_effect=?,
            restore_point_json=COALESCE(restore_point_json, ?), restore_binding_json=COALESCE(restore_binding_json, ?),
            attention_json=?, updated_at=?, terminal_at=? WHERE operation_id=?
      `).run(
        state,
        digest(readbackDigestValue, "readback digest"),
        artifactJson,
        outcome,
        effectValue ?? null,
        current.restorePoint === null ? restorePointJson : null,
        current.restorePoint === null ? restoreBindingJson : null,
        JSON.stringify(verified ? [] : outcome === "mismatch" ? ["readback_did_not_match_frozen_comparator"] : ["readback_unavailable"]),
        now,
        outcome === "unconfirmed" ? null : now,
        operationId,
      );
      return this.get(operationId);
    });
  }

  /**
   * The encrypted pre-image envelope for a field restore point, or null when the change carries no
   * field restore point. It is the ciphertext only; the caller decrypts it with the same key and
   * artifact kind the batch engine uses.
   */
  getRestoreBinding(operationIdValue: string): JsonObject | null {
    this.assertOpen();
    const operationId = identifier(operationIdValue, "operation id");
    const row = this.database.prepare("SELECT restore_binding_json FROM provider_effect_operations WHERE operation_id=?")
      .get(operationId) as { restore_binding_json: string | null } | undefined;
    if (!row) throw new Error("provider effect operation does not exist");
    if (!row.restore_binding_json) return null;
    return normalizeResultBindingArtifactEnvelope(JSON.parse(row.restore_binding_json) as unknown);
  }

  close(): void {
    if (this.closed) return;
    this.database.close();
    this.closed = true;
  }
}

export function effectOperationProjection(record: EffectOperationRecord): JsonObject {
  const {
    forwardedRequest: _forwardedRequest,
    personCloseCausalSequence: _personCloseCausalSequence,
    ...projection
  } = record;
  const requestedBy = normalizeRequestedBy(record.plan.requestedBy);
  return structuredClone({
    ...projection,
    ...(requestedBy ? { requestedBy } : {}),
  }) as unknown as JsonObject;
}

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  EFFECT_TARGET_IDENTITY_VERSION,
  isCorrectableEffectOperation,
  ProviderEffectBroker,
  ProviderEffectParentAuthorityError,
  ProviderEffectTargetConflictError,
  ProviderEffectTargetScopeUnknownError,
} from "../src/index.js";

const roots: string[] = [];
let sequence = 0;
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function create(broker: ProviderEffectBroker, input: Partial<Parameters<ProviderEffectBroker["create"]>[0]> = {}) {
  const sourceOperationId = `operation:effect-${++sequence}`;
  return broker.create({
    publicToolName: "canvas_page_update",
    sourceId: "morrow-legacy",
    sourceToolName: "canvas_page_update",
    catalogDigest: "a".repeat(64),
    request: { page_id: "42", title: "Original" },
    forwardedRequest: { page_id: "42", title: "Original", _morrow: { operation_id: sourceOperationId } },
    sourceOperationId,
    authority: {
      profileDigest: "1".repeat(64),
      actorDigest: "2".repeat(64),
      providerPrincipalDigest: "3".repeat(64),
      connectionGeneration: 1,
      catalogDigest: "a".repeat(64),
      approvalClass: "standard",
      targetSetDigest: "4".repeat(64),
    },
    ...input,
  });
}

function authorityForTarget(target: string) {
  return {
    profileDigest: "1".repeat(64),
    actorDigest: "2".repeat(64),
    providerPrincipalDigest: "3".repeat(64),
    connectionGeneration: 1,
    catalogDigest: "a".repeat(64),
    approvalClass: "standard",
    targetSetDigest: target.repeat(64),
  } as const;
}

function writeUnversionedEffectDatabase(path: string): void {
  const database = new DatabaseSync(path);
  const now = "2026-09-06T00:00:00.000Z";
  const authority = {
    profileDigest: "1".repeat(64),
    actorDigest: "2".repeat(64),
    providerPrincipalDigest: "3".repeat(64),
    connectionGeneration: 1,
    catalogDigest: "a".repeat(64),
    approvalClass: "standard",
    targetSetDigest: "4".repeat(64),
  };
  database.exec(`
    CREATE TABLE provider_effect_operations (
      operation_id TEXT PRIMARY KEY,
      public_tool_name TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_tool_name TEXT NOT NULL,
      catalog_digest TEXT NOT NULL,
      target_identity_digest TEXT,
      provider_principal_digest TEXT NOT NULL,
      request_digest TEXT NOT NULL,
      forwarded_request_digest TEXT NOT NULL,
      forwarded_request_json TEXT NOT NULL,
      plan_digest TEXT NOT NULL,
      plan_json TEXT NOT NULL,
      source_operation_id TEXT,
      source_binding_id TEXT,
      readback_json TEXT,
      correction_of TEXT,
      state TEXT NOT NULL,
      approval_grant_digest TEXT,
      approval_expires_at TEXT,
      approval_consumed_at TEXT,
      effect_receipt_id TEXT,
      dispatch_attempt INTEGER NOT NULL,
      upstream_result_digest TEXT,
      source_result_state TEXT,
      source_task_id TEXT,
      readback_digest TEXT,
      verification_status TEXT,
      attention_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      terminal_at TEXT
    ) STRICT;
  `);
  const insert = database.prepare(`
    INSERT INTO provider_effect_operations(
      operation_id, public_tool_name, source_id, source_tool_name, catalog_digest,
      target_identity_digest, provider_principal_digest,
      request_digest, forwarded_request_digest, forwarded_request_json, plan_digest, plan_json,
      state, dispatch_attempt, verification_status, attention_json, created_at, updated_at
    ) VALUES (?, 'canvas_page_update', ?, 'canvas_page_update', ?, ?, ?, ?, ?, ?, ?, ?, 'dispatching', 1, 'unconfirmed', '[]', ?, ?)
  `);
  for (const [operationId, targetIdentityDigest] of [
    ["op:legacy-null-target", null],
    ["op:legacy-v2-target", "2".repeat(64)],
  ] as const) {
    insert.run(
      operationId,
      "canvas-connector-a",
      authority.catalogDigest,
      targetIdentityDigest,
      authority.providerPrincipalDigest,
      "5".repeat(64),
      "6".repeat(64),
      JSON.stringify({ course_id: "42" }),
      "7".repeat(64),
      JSON.stringify({ authority, arguments: { course_id: "42" } }),
      now,
      now,
    );
  }
  database.prepare(`
    INSERT INTO provider_effect_operations(
      operation_id, public_tool_name, source_id, source_tool_name, catalog_digest,
      target_identity_digest, provider_principal_digest,
      request_digest, forwarded_request_digest, forwarded_request_json, plan_digest, plan_json,
      state, approval_grant_digest, approval_expires_at, dispatch_attempt, verification_status,
      attention_json, created_at, updated_at
    ) VALUES ('op:legacy-approved-plan', 'canvas_page_update', 'canvas-connector-a', 'canvas_page_update', ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, '2030-01-01T00:00:00.000Z', 0, 'unconfirmed', '[]', ?, ?)
  `).run(
    authority.catalogDigest,
    "3".repeat(64),
    authority.providerPrincipalDigest,
    "a".repeat(64),
    "b".repeat(64),
    JSON.stringify({ course_id: "42" }),
    "c".repeat(64),
    JSON.stringify({ authority, arguments: { course_id: "42" } }),
    "d".repeat(64),
    now,
    now,
  );
  database.close();
}

/**
 * A database written by a Morrow that predates the closed_by_person state. Its
 * CHECK constraint is the old list, so opening it proves the migration runs.
 */
function writeCheckedLegacyEffectDatabase(path: string): void {
  const database = new DatabaseSync(path);
  const now = "2026-09-06T00:00:00.000Z";
  const authority = {
    profileDigest: "1".repeat(64),
    actorDigest: "2".repeat(64),
    providerPrincipalDigest: "3".repeat(64),
    connectionGeneration: 1,
    catalogDigest: "a".repeat(64),
    approvalClass: "standard",
    targetSetDigest: "4".repeat(64),
  };
  database.exec(`
    CREATE TABLE provider_effect_operations (
      operation_id TEXT PRIMARY KEY,
      public_tool_name TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_tool_name TEXT NOT NULL,
      catalog_digest TEXT NOT NULL,
      target_identity_digest TEXT,
      target_identity_version TEXT,
      provider_principal_digest TEXT,
      request_digest TEXT NOT NULL,
      forwarded_request_digest TEXT NOT NULL,
      forwarded_request_json TEXT NOT NULL,
      plan_digest TEXT NOT NULL,
      plan_json TEXT NOT NULL,
      source_operation_id TEXT,
      source_binding_id TEXT,
      readback_json TEXT,
      correction_of TEXT,
      state TEXT NOT NULL CHECK(state IN ('awaiting_approval','approved','dispatching','awaiting_inner_approval','awaiting_verification','verified','failed','applied_or_unknown','cancelled')),
      approval_grant_digest TEXT,
      approval_expires_at TEXT,
      approval_consumed_at TEXT,
      effect_receipt_id TEXT,
      dispatch_attempt INTEGER NOT NULL,
      upstream_result_digest TEXT,
      source_result_state TEXT,
      source_task_id TEXT,
      readback_digest TEXT,
      verification_status TEXT,
      attention_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      terminal_at TEXT
    ) STRICT;
  `);
  database.prepare(`
    INSERT INTO provider_effect_operations(
      operation_id, public_tool_name, source_id, source_tool_name, catalog_digest,
      target_identity_digest, target_identity_version, provider_principal_digest,
      request_digest, forwarded_request_digest, forwarded_request_json, plan_digest, plan_json,
      state, approval_consumed_at, effect_receipt_id, dispatch_attempt, verification_status,
      attention_json, created_at, updated_at, terminal_at
    ) VALUES ('op:legacy-uncertain', 'canvas_page_update', 'canvas-connector-a', 'canvas_page_update', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'applied_or_unknown', ?, 'effect:legacy', 1, 'unconfirmed', ?, ?, ?, ?)
  `).run(
    authority.catalogDigest,
    authority.targetSetDigest,
    EFFECT_TARGET_IDENTITY_VERSION,
    authority.providerPrincipalDigest,
    "5".repeat(64),
    "6".repeat(64),
    JSON.stringify({ course_id: "42" }),
    "7".repeat(64),
    JSON.stringify({ authority, arguments: { course_id: "42" } }),
    now,
    JSON.stringify(["provider_effect_may_have_landed"]),
    now,
    now,
    now,
  );
  // The old constraint refuses the new state, which is what the migration fixes.
  expect(() => database.prepare(
    "UPDATE provider_effect_operations SET state='closed_by_person' WHERE operation_id='op:legacy-uncertain'",
  ).run()).toThrow(/CHECK constraint/);
  database.close();
}

describe("ProviderEffectBroker", () => {
  it("reuses a source operation only for the complete same frozen effect identity", () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    const sourceOperationId = "operation:complete-frozen-identity";
    const request = { page_id: "42", title: "Original" };
    const forwardedRequest = { ...request, _morrow: { operation_id: sourceOperationId } };
    const readback = { tool: "canvas_page_get", arguments: { page_id: "42" }, expectedDigest: "b".repeat(64) };
    const shared = { sourceOperationId, request, forwardedRequest, readback };
    const original = create(broker, shared);
    broker.approve(original.operationId);
    broker.reserveDispatch(original.operationId);
    broker.settleResponse(original.operationId, { upstreamResultDigest: "c".repeat(64) });
    broker.recordReadback(original.operationId, readback.expectedDigest, "verified");

    expect(create(broker, { ...shared, requestedBy: { clientName: "A retry", clientVersion: "1" } }))
      .toMatchObject({ operationId: original.operationId, state: "verified", verificationStatus: "verified" });
    expect(() => create(broker, {
      ...shared,
      authority: { ...authorityForTarget("4"), providerPrincipalDigest: "9".repeat(64), connectionGeneration: 2 },
    })).toThrow("source operation identity is already bound to a different frozen plan");
    expect(() => create(broker, {
      ...shared,
      authority: {
        ...authorityForTarget("4"), editPolicyDigest: "d".repeat(64), editPolicyRevision: 3,
      },
      authorization: { kind: "edit_scope", policyDigest: "d".repeat(64), policyRevision: 3 },
    })).toThrow("source operation identity is already bound to a different frozen plan");
    expect(() => create(broker, {
      ...shared,
      readback: { ...readback, expectedDigest: "e".repeat(64) },
    })).toThrow("source operation identity is already bound to a different frozen plan");
    broker.close();
  });

  it("freezes plans and binds one expiring, single-use approval grant", () => {
    let clock = new Date("2026-09-04T00:00:00.000Z");
    const broker = new ProviderEffectBroker({ path: ":memory:", now: () => clock });
    const request = { page_id: "42", title: "Original" };
    const operation = create(broker, { request });
    request.title = "Mutated";
    expect((broker.get(operation.operationId).plan.arguments as { title: string }).title).toBe("Original");

    const approved = broker.approve(operation.operationId);
    expect(approved.approvalGrantDigest).toMatch(/^[0-9a-f]{64}$/);
    const dispatched = broker.reserveDispatch(operation.operationId);
    expect(dispatched.state).toBe("dispatching");
    expect(dispatched.dispatchAttempt).toBe(1);
    expect(() => broker.reserveDispatch(operation.operationId)).toThrow("cannot dispatch");

    const stale = create(broker);
    broker.approve(stale.operationId);
    expect(() => broker.reserveDispatch(stale.operationId, {
      ...(stale.plan.authority as Parameters<ProviderEffectBroker["reserveDispatch"]>[1]),
      connectionGeneration: 2,
    })).toThrow(/authority changed/);

    const expiring = create(broker, { approvalTtlMs: 60_000 });
    clock = new Date("2026-09-04T00:01:01.000Z");
    expect(broker.approve(expiring.operationId).state).toBe("cancelled");
    broker.close();
  });

  it("records ambiguity, fresh comparator evidence, and correction lineage", () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    const unknown = create(broker);
    broker.approve(unknown.operationId);
    broker.reserveDispatch(unknown.operationId);
    expect(broker.settleFailure(unknown.operationId, { timeout: true }, true).state).toBe("applied_or_unknown");

    const verified = create(broker, {
      authority: authorityForTarget("5"),
      readback: { tool: "canvas_page_get", arguments: { page_id: "42" }, expectedDigest: "b".repeat(64) },
    });
    broker.approve(verified.operationId);
    broker.reserveDispatch(verified.operationId);
    broker.settleResponse(verified.operationId, { upstreamResultDigest: "c".repeat(64) });
    expect(broker.recordReadback(verified.operationId, "d".repeat(64), "unconfirmed").state).toBe("awaiting_verification");
    expect(broker.recordReadback(verified.operationId, "b".repeat(64), "verified").state).toBe("verified");

    const innerApproval = create(broker, {
      authority: authorityForTarget("6"),
      readback: { tool: "canvas_page_get", arguments: { page_id: "42" }, expectedDigest: "e".repeat(64) },
    });
    broker.approve(innerApproval.operationId);
    broker.reserveDispatch(innerApproval.operationId);
    broker.settleResponse(innerApproval.operationId, {
      upstreamResultDigest: "f".repeat(64),
      innerApprovalRequired: true,
    });
    expect(() => broker.recordReadback(innerApproval.operationId, "e".repeat(64), "verified")).toThrow();

    const correction = create(broker, { authority: authorityForTarget("5"), correctionOf: verified.operationId });
    expect(correction.correctionOf).toBe(verified.operationId);
    expect(correction.operationId).not.toBe(verified.operationId);
    broker.close();
  });

  it("settles a failure whose detail is a thrown value, so nothing stays dispatching", () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    const settledWith = (detail: unknown, target: string) => {
      const operation = create(broker, { authority: authorityForTarget(target) });
      broker.approve(operation.operationId);
      broker.reserveDispatch(operation.operationId);
      return broker.settleFailure(operation.operationId, detail, false);
    };
    const roster = settledWith(new Error("learner_roster_source_unavailable"), "5");
    expect(roster).toMatchObject({ state: "failed" });
    expect(roster.attention[0]).toBe("dispatch_failed_before_send");
    expect(roster.terminalAt).not.toBeNull();
    const token = settledWith(new TypeError("learner_token_unavailable"), "6");
    expect(token.attention.at(-1)).toMatch(/^[0-9a-f]{64}$/u);
    expect(token.attention.at(-1)).not.toBe(roster.attention.at(-1));
    expect(settledWith(undefined, "7")).toMatchObject({ state: "failed" });
    expect(settledWith(new Map([["kind", "not json"]]), "8")).toMatchObject({ state: "failed" });
    expect(broker.hasActiveOperations()).toBe(false);
    broker.close();
  });

  it("records cancellation after reservation only while provider dispatch is still disproved", () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    const operation = create(broker);
    broker.approve(operation.operationId);
    broker.reserveDispatch(operation.operationId);
    expect(broker.settleCancelledBeforeSend(operation.operationId)).toMatchObject({
      state: "cancelled",
      dispatchAttempt: 1,
      attention: ["cancelled_before_dispatch"],
    });
    expect(() => broker.settleFailure(operation.operationId, { timeout: true }, true)).toThrow(/cannot fail from cancelled/);
    broker.close();
  });

  it("marks an interrupted dispatch ambiguous on restart and never replays it", () => {
    const root = mkdtempSync(join(tmpdir(), "morrow-effects-"));
    roots.push(root);
    const path = join(root, "operations.sqlite3");
    const first = new ProviderEffectBroker({ path });
    const operation = create(first);
    first.approve(operation.operationId);
    first.reserveDispatch(operation.operationId);
    first.close();

    const restarted = new ProviderEffectBroker({ path });
    const recovered = restarted.get(operation.operationId);
    expect(recovered).toMatchObject({
      state: "applied_or_unknown",
      dispatchAttempt: 1,
      attention: ["process_restart_after_dispatch"],
    });
    expect(recovered.personCloseCausalSequence).toBeTypeOf("number");
    expect(() => restarted.reserveDispatch(operation.operationId)).toThrow();
    restarted.close();

    const reopened = new ProviderEffectBroker({ path });
    expect(reopened.get(operation.operationId).personCloseCausalSequence)
      .toBe(recovered.personCloseCausalSequence);
    reopened.close();
  });

  it("blocks an overlapping target across clients, permits another course, and releases only after a safe result", () => {
    const root = mkdtempSync(join(tmpdir(), "morrow-effects-conflict-"));
    roots.push(root);
    const path = join(root, "operations.sqlite3");
    const first = new ProviderEffectBroker({ path });
    const second = new ProviderEffectBroker({ path });
    const target42 = authorityForTarget("4");
    const target43 = authorityForTarget("5");
    const firstTarget = create(first, { authority: target42, sourceOperationId: "operation:client-a" });
    const sameTarget = create(second, {
      authority: target42,
      sourceOperationId: "operation:client-b",
      request: { page_id: "42", title: "Different requested value" },
      forwardedRequest: { page_id: "42", title: "Different requested value", _morrow: { operation_id: "operation:client-b" } },
    });
    const differentCourse = create(second, {
      authority: target43,
      sourceOperationId: "operation:client-c",
      request: { page_id: "43", title: "Concurrent course" },
      forwardedRequest: { page_id: "43", title: "Concurrent course", _morrow: { operation_id: "operation:client-c" } },
    });
    first.approve(firstTarget.operationId);
    second.approve(sameTarget.operationId);
    second.approve(differentCourse.operationId);
    expect(first.reserveDispatch(firstTarget.operationId)).toMatchObject({ state: "dispatching" });
    expect(() => second.reserveDispatch(sameTarget.operationId)).toThrow(ProviderEffectTargetConflictError);
    expect(second.recordTargetConflict(sameTarget.operationId)).toMatchObject({
      state: "approved", dispatchAttempt: 0, attention: ["provider_effect_target_conflict"],
    });
    expect(first.get(sameTarget.operationId).attention).toEqual(["provider_effect_target_conflict"]);
    expect(second.reserveDispatch(differentCourse.operationId)).toMatchObject({ state: "dispatching" });
    expect(first.settleFailure(firstTarget.operationId, { refusedBeforeSend: true }, false)).toMatchObject({ state: "failed" });
    expect(second.reserveDispatch(sameTarget.operationId)).toMatchObject({ state: "dispatching", attention: [] });
    first.close();
    second.close();
  });

  it("blocks one provider object across connector sources and principals", () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    const sharedTarget = authorityForTarget("8");
    const first = create(broker, {
      sourceId: "canvas-connector-a",
      authority: { ...sharedTarget, actorDigest: "6".repeat(64), providerPrincipalDigest: "7".repeat(64) },
    });
    const sameObjectOtherPrincipal = create(broker, {
      sourceId: "canvas-connector-b",
      authority: { ...sharedTarget, actorDigest: "8".repeat(64), providerPrincipalDigest: "9".repeat(64) },
    });
    const differentSite = create(broker, {
      sourceId: "canvas-connector-b",
      authority: authorityForTarget("9"),
    });

    broker.approve(first.operationId);
    broker.approve(sameObjectOtherPrincipal.operationId);
    broker.approve(differentSite.operationId);
    expect(broker.reserveDispatch(first.operationId)).toMatchObject({ state: "dispatching" });
    expect(() => broker.reserveDispatch(sameObjectOtherPrincipal.operationId))
      .toThrow(ProviderEffectTargetConflictError);
    expect(broker.reserveDispatch(differentSite.operationId)).toMatchObject({ state: "dispatching" });
    broker.close();
  });

  it("keeps a restarted uncertain target blocked until a verified readback", () => {
    const root = mkdtempSync(join(tmpdir(), "morrow-effects-restart-conflict-"));
    roots.push(root);
    const path = join(root, "operations.sqlite3");
    const target = authorityForTarget("7");
    const first = new ProviderEffectBroker({ path });
    const sent = create(first, { authority: target, sourceOperationId: "operation:restart-a" });
    first.approve(sent.operationId);
    first.reserveDispatch(sent.operationId);
    first.close();

    const restarted = new ProviderEffectBroker({ path });
    const next = create(restarted, { authority: target, sourceOperationId: "operation:restart-b" });
    restarted.approve(next.operationId);
    expect(() => restarted.reserveDispatch(next.operationId)).toThrow(ProviderEffectTargetConflictError);
    expect(restarted.recordReadback(sent.operationId, "8".repeat(64), "verified")).toMatchObject({ state: "verified" });
    expect(restarted.reserveDispatch(next.operationId)).toMatchObject({ state: "dispatching" });
    restarted.close();
  });

  it("clears a locked target through a verified or mismatched readback or a person-confirmed close-out, and not otherwise", () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    const readback = { tool: "canvas_page_get", arguments: { page_id: "42" }, expectedDigest: "b".repeat(64) };
    const sent = (target: string, suffix: string) => {
      const operation = create(broker, {
        authority: authorityForTarget(target),
        sourceOperationId: `operation:exit-${suffix}`,
        readback,
      });
      broker.approve(operation.operationId);
      broker.reserveDispatch(operation.operationId);
      return operation.operationId;
    };
    const queued = (target: string, suffix: string) => {
      const operation = create(broker, {
        authority: authorityForTarget(target),
        sourceOperationId: `operation:queued-${suffix}`,
      });
      broker.approve(operation.operationId);
      return operation.operationId;
    };

    // Exit 1: Morrow's own fresh readback matches, so the record is verified and
    // the target is free.
    const verifiedWrite = sent("4", "verified");
    broker.settleResponse(verifiedWrite, { upstreamResultDigest: "c".repeat(64) });
    const afterVerified = queued("4", "verified");
    expect(() => broker.reserveDispatch(afterVerified)).toThrow(ProviderEffectTargetConflictError);
    expect(broker.recordReadback(verifiedWrite, readback.expectedDigest, "verified")).toMatchObject({
      state: "verified", verificationStatus: "verified", attention: [],
    });
    expect(broker.reserveDispatch(afterVerified)).toMatchObject({ state: "dispatching" });

    // Exit 2: nothing proves the change, so a person checked the saved state and
    // closed it. Morrow still does not claim it verified the change.
    const uncertainWrite = sent("5", "person");
    broker.settleFailure(uncertainWrite, { gatewayUnreachable: true }, true);
    const uncertain = broker.get(uncertainWrite);
    expect(uncertain).toMatchObject({ state: "applied_or_unknown" });
    expect(uncertain.personCloseCausalSequence).toBeTypeOf("number");
    const afterPersonClose = queued("5", "person");
    expect(() => broker.reserveDispatch(afterPersonClose)).toThrow(ProviderEffectTargetConflictError);
    expect(() => broker.closeAfterPersonCheck(
      uncertainWrite,
      "9".repeat(64),
      uncertain.personCloseCausalSequence!,
    )).toThrow(/read prepared after the effect became unresolved/);
    const closed = broker.closeAfterPersonCheck(
      uncertainWrite,
      "9".repeat(64),
      uncertain.personCloseCausalSequence! + 1,
    );
    expect(closed).toMatchObject({
      state: "closed_by_person",
      verificationStatus: "unconfirmed",
      personObservedStateDigest: "9".repeat(64),
      attention: ["closed_after_person_checked_saved_state"],
    });
    expect(closed.terminalAt).toBe(closed.updatedAt);
    expect(broker.reserveDispatch(afterPersonClose)).toMatchObject({ state: "dispatching" });

    // Exit 3: the fresh readback proves the provider saved something other than
    // the approved change. The change failed, and the record says so: it is not
    // verified and not left as a change Morrow could not check.
    const mismatchedWrite = sent("7", "mismatched");
    broker.settleResponse(mismatchedWrite, { upstreamResultDigest: "d".repeat(64) });
    const afterMismatch = queued("7", "mismatched");
    expect(() => broker.reserveDispatch(afterMismatch)).toThrow(ProviderEffectTargetConflictError);
    const mismatched = broker.recordReadback(mismatchedWrite, "f".repeat(64), "mismatch");
    expect(mismatched).toMatchObject({
      state: "failed",
      verificationStatus: "mismatch",
      readbackDigest: "f".repeat(64),
      attention: ["readback_did_not_match_frozen_comparator"],
    });
    expect(mismatched.terminalAt).toBe(mismatched.updatedAt);
    expect(broker.reserveDispatch(afterMismatch)).toMatchObject({ state: "dispatching" });
    // A mismatched change was sent, so it can still take a correction.
    expect(isCorrectableEffectOperation(mismatched)).toBe(true);
    expect(isCorrectableEffectOperation({ state: "failed", verificationStatus: null })).toBe(false);

    // No exit: the fresh readback could not be compared, so the record stays
    // unresolved and keeps holding its target.
    const unresolvedWrite = sent("6", "unresolved");
    broker.settleResponse(unresolvedWrite, { upstreamResultDigest: "d".repeat(64) });
    expect(broker.recordReadback(unresolvedWrite, "e".repeat(64), "unconfirmed")).toMatchObject({
      state: "awaiting_verification",
      verificationStatus: "unconfirmed",
      attention: ["readback_unavailable"],
      terminalAt: null,
    });
    const afterUnresolved = queued("6", "unresolved");
    expect(() => broker.reserveDispatch(afterUnresolved)).toThrow(ProviderEffectTargetConflictError);
    expect(() => broker.recordReadback(unresolvedWrite, "e".repeat(64), true as never)).toThrow(/readback outcome/);

    // A settled record is never reopened, and a close-out without a real digest
    // is refused before anything is written.
    expect(() => broker.closeAfterPersonCheck(verifiedWrite, "9".repeat(64), 1)).toThrow(/cannot be closed by a person/);
    expect(() => broker.closeAfterPersonCheck(uncertainWrite, "9".repeat(64), 1)).toThrow(/cannot be closed by a person/);
    expect(() => broker.closeAfterPersonCheck(unresolvedWrite, "not-a-digest", 1)).toThrow(/SHA-256/);
    expect(broker.get(unresolvedWrite).state).toBe("awaiting_verification");
    broker.close();
  });

  it("names the operation that holds a blocked target in both refusals", () => {
    const root = mkdtempSync(join(tmpdir(), "morrow-effects-blocking-id-"));
    roots.push(root);
    const path = join(root, "operations.sqlite3");
    writeUnversionedEffectDatabase(path);
    const broker = new ProviderEffectBroker({ path });

    const held = create(broker, { authority: authorityForTarget("4"), sourceOperationId: "operation:holds-target" });
    broker.approve(held.operationId);
    broker.reserveDispatch(held.operationId);
    broker.settleResponse(held.operationId, { upstreamResultDigest: "c".repeat(64) });
    const blocked = create(broker, { authority: authorityForTarget("4"), sourceOperationId: "operation:blocked" });
    broker.approve(blocked.operationId);
    try {
      broker.reserveDispatch(blocked.operationId);
      expect.unreachable("the overlapping target must be refused");
    } catch (error) {
      expect(error).toBeInstanceOf(ProviderEffectTargetConflictError);
      expect((error as ProviderEffectTargetConflictError).operationId).toBe(held.operationId);
      expect((error as Error).message).toContain(held.operationId);
    }

    const historical = create(broker, { authority: authorityForTarget("7"), sourceOperationId: "operation:after-legacy" });
    broker.approve(historical.operationId);
    try {
      broker.reserveDispatch(historical.operationId, undefined, { enforceHistoricalTargetScopeBarrier: true });
      expect.unreachable("the unversioned historical scope must be refused");
    } catch (error) {
      expect(error).toBeInstanceOf(ProviderEffectTargetScopeUnknownError);
      const blocking = (error as ProviderEffectTargetScopeUnknownError).operationId;
      expect(["op:legacy-null-target", "op:legacy-v2-target"]).toContain(blocking);
      expect((error as Error).message).toContain(blocking);
    }
    broker.close();
  });

  it("adds the person close-out state to an existing database without changing a saved row", () => {
    const root = mkdtempSync(join(tmpdir(), "morrow-effects-person-close-migration-"));
    roots.push(root);
    const path = join(root, "operations.sqlite3");
    writeCheckedLegacyEffectDatabase(path);

    const broker = new ProviderEffectBroker({ path });
    expect(broker.get("op:legacy-uncertain")).toMatchObject({
      state: "applied_or_unknown",
      dispatchAttempt: 1,
      verificationStatus: "unconfirmed",
      attention: ["provider_effect_may_have_landed"],
      personObservedStateDigest: null,
    });
    const migrated = broker.get("op:legacy-uncertain");
    expect(migrated.personCloseCausalSequence).toBeTypeOf("number");
    expect(broker.closeAfterPersonCheck(
      "op:legacy-uncertain",
      "a".repeat(64),
      migrated.personCloseCausalSequence! + 1,
    )).toMatchObject({
      state: "closed_by_person",
      personObservedStateDigest: "a".repeat(64),
      attention: ["closed_after_person_checked_saved_state"],
    });
    broker.close();

    const reopened = new ProviderEffectBroker({ path });
    expect(reopened.get("op:legacy-uncertain").state).toBe("closed_by_person");
    reopened.close();
  });

  it("adds the mismatch readback outcome to a database written before it, keeping every saved row and constraint", () => {
    const root = mkdtempSync(join(tmpdir(), "morrow-effects-mismatch-migration-"));
    roots.push(root);
    const path = join(root, "operations.sqlite3");
    const first = new ProviderEffectBroker({ path });
    const readback = { tool: "canvas_page_get", arguments: { page_id: "42" }, expectedDigest: "b".repeat(64) };
    const saved = create(first, { authority: authorityForTarget("8"), readback });
    first.approve(saved.operationId);
    first.reserveDispatch(saved.operationId);
    first.settleResponse(saved.operationId, { upstreamResultDigest: "c".repeat(64) });
    first.close();
    // Rewrite the table as the previous release defined it: the same columns, a
    // readback outcome that allows no mismatch, and identities that must be set.
    const database = new DatabaseSync(path);
    const sql = (database.prepare("SELECT sql FROM sqlite_master WHERE name='provider_effect_operations'").get() as { sql: string }).sql;
    const previous = sql.replace("'not_requested','unconfirmed','verified','mismatch'", "'not_requested','unconfirmed','verified'")
      .replace("CREATE TABLE provider_effect_operations", "CREATE TABLE provider_effect_operations_previous");
    expect(previous).not.toContain("'mismatch'");
    expect(previous).toContain("target_identity_digest TEXT NOT NULL");
    database.exec(`${previous}; INSERT INTO provider_effect_operations_previous SELECT * FROM provider_effect_operations;
      DROP TABLE provider_effect_operations; ALTER TABLE provider_effect_operations_previous RENAME TO provider_effect_operations;`);
    expect(() => database.prepare("UPDATE provider_effect_operations SET verification_status='mismatch'").run()).toThrow(/CHECK constraint/);
    database.close();

    const reopened = new ProviderEffectBroker({ path });
    expect(reopened.get(saved.operationId)).toMatchObject({ state: "awaiting_verification", verificationStatus: "unconfirmed" });
    expect(reopened.recordReadback(saved.operationId, "f".repeat(64), "mismatch")).toMatchObject({
      state: "failed", verificationStatus: "mismatch",
    });
    reopened.close();
    const check = new DatabaseSync(path);
    const migrated = (check.prepare("SELECT sql FROM sqlite_master WHERE name='provider_effect_operations'").get() as { sql: string }).sql;
    check.close();
    expect(migrated).toContain("'mismatch'");
    expect(migrated).toContain("target_identity_digest TEXT NOT NULL");
  });

  it("keeps unversioned dispatched effects as a global connector barrier without treating old drafts as sent", () => {
    const root = mkdtempSync(join(tmpdir(), "morrow-effects-legacy-target-scope-"));
    roots.push(root);
    const path = join(root, "operations.sqlite3");
    writeUnversionedEffectDatabase(path);

    const broker = new ProviderEffectBroker({ path });
    expect(broker.get("op:legacy-null-target")).toMatchObject({
      targetIdentityDigest: null,
      targetIdentityVersion: null,
      state: "applied_or_unknown",
      dispatchAttempt: 1,
    });
    expect(broker.get("op:legacy-v2-target")).toMatchObject({
      targetIdentityDigest: "2".repeat(64),
      targetIdentityVersion: null,
      state: "applied_or_unknown",
      dispatchAttempt: 1,
    });
    expect(() => broker.reserveDispatch("op:legacy-approved-plan", undefined, {
      enforceHistoricalTargetScopeBarrier: true,
    })).toThrow("predates the current target identity");
    expect(broker.get("op:legacy-approved-plan")).toMatchObject({
      targetIdentityVersion: null,
      state: "approved",
      dispatchAttempt: 0,
    });

    const sameSource = create(broker, {
      sourceId: "canvas-connector-a",
      sourceOperationId: "operation:v3-same-source",
      authority: authorityForTarget("7"),
    });
    const differentSource = create(broker, {
      sourceId: "canvas-connector-b",
      sourceOperationId: "operation:v3-different-source",
      authority: authorityForTarget("8"),
    });
    expect(sameSource.targetIdentityVersion).toBe(EFFECT_TARGET_IDENTITY_VERSION);
    expect(differentSource.targetIdentityVersion).toBe(EFFECT_TARGET_IDENTITY_VERSION);
    broker.approve(sameSource.operationId);
    broker.approve(differentSource.operationId);

    for (const operation of [sameSource, differentSource]) {
      expect(() => broker.reserveDispatch(operation.operationId, undefined, {
        enforceHistoricalTargetScopeBarrier: true,
      })).toThrow(ProviderEffectTargetScopeUnknownError);
      expect(broker.get(operation.operationId)).toMatchObject({
        state: "approved",
        dispatchAttempt: 0,
      });
      expect(broker.recordTargetConflict(operation.operationId, "provider_effect_target_scope_unknown").attention)
        .toContain("provider_effect_target_scope_unknown");
    }

    broker.close();
  });

  it("treats a pre-v5 holder named by the slug digest as a conflict with a resolved page-id operation", () => {
    const root = mkdtempSync(join(tmpdir(), "morrow-effects-historical-alias-"));
    roots.push(root);
    const path = join(root, "operations.sqlite3");
    writeUnversionedEffectDatabase(path);
    const broker = new ProviderEffectBroker({ path });

    const slugDigest = "b".repeat(64);
    const pageIdDigest = "e".repeat(64);
    const resolved = create(broker, {
      sourceOperationId: "operation:resolved-page-id",
      authority: {
        ...authorityForTarget("e"),
        targetSetDigest: pageIdDigest,
        aliasTargetDigests: [slugDigest],
      },
    });
    broker.approve(resolved.operationId);

    // op:legacy-v2-target is a pre-v5 holder. Its named target under the old rule
    // is the slug digest, which the resolved operation carries only as an alias.
    // The unrelated null-target row is named apart so only the alias matches.
    expect(() => broker.reserveDispatch(resolved.operationId, undefined, {
      enforceHistoricalTargetScopeBarrier: true,
      historicalTargetIdentities: new Map([
        ["op:legacy-null-target", "f".repeat(64)],
        ["op:legacy-v2-target", slugDigest],
      ]),
    })).toThrow(ProviderEffectTargetConflictError);
    broker.close();
  });

  it("serializes parent-batch revocation with dispatch reservation", () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    expect(broker.registerBatch("batch:cancel-first")).toBe("active");
    const cancelled = create(broker, { sourceOperationId: "operation:cancel-first" });
    broker.bindBatchOperation("batch:cancel-first", "child:1", cancelled.operationId);
    broker.approve(cancelled.operationId);

    const revocation = broker.revokeBatch("batch:cancel-first", "batch_cancelled");
    expect(revocation.operations).toMatchObject([{
      batchId: "batch:cancel-first",
      childId: "child:1",
      operation: { operationId: cancelled.operationId, state: "cancelled", dispatchAttempt: 0 },
    }]);
    expect(() => broker.reserveDispatch(cancelled.operationId)).toThrow(/cannot dispatch from cancelled/);
    expect(broker.registerBatch("batch:cancel-first")).toBe("revoked");

    expect(broker.registerBatch("batch:reserve-first")).toBe("active");
    const reserved = create(broker, {
      sourceOperationId: "operation:reserve-first",
      authority: authorityForTarget("8"),
    });
    broker.bindBatchOperation("batch:reserve-first", "child:2", reserved.operationId);
    broker.approve(reserved.operationId);
    expect(broker.reserveDispatch(reserved.operationId)).toMatchObject({ state: "dispatching", dispatchAttempt: 1 });
    expect(broker.revokeBatch("batch:reserve-first", "batch_cancelled").operations).toMatchObject([{
      childId: "child:2",
      operation: { state: "dispatching", dispatchAttempt: 1 },
    }]);

    expect(broker.registerBatch("batch:revoked-before-bind")).toBe("active");
    broker.revokeBatch("batch:revoked-before-bind", "batch_creation_failed");
    const legacy = create(broker, {
      sourceOperationId: "operation:legacy-bind",
      authority: authorityForTarget("9"),
    });
    expect(broker.bindBatchOperation("batch:revoked-before-bind", "child:3", legacy.operationId).operation)
      .toMatchObject({ state: "cancelled", dispatchAttempt: 0 });
    expect(() => broker.reserveDispatch(legacy.operationId)).toThrow(/cannot dispatch from cancelled/);
    broker.close();
  });

  it("refuses an approved child when its durable parent authority is revoked", () => {
    const root = mkdtempSync(join(tmpdir(), "morrow-effects-parent-authority-"));
    roots.push(root);
    const path = join(root, "operations.sqlite3");
    const broker = new ProviderEffectBroker({ path });
    broker.registerBatch("batch:parent-check");
    const operation = create(broker, { sourceOperationId: "operation:parent-check" });
    broker.bindBatchOperation("batch:parent-check", "child:1", operation.operationId);
    broker.approve(operation.operationId);
    broker.revokeBatch("batch:parent-check", "batch_terminal");
    expect(() => broker.reserveDispatch(operation.operationId)).toThrow(/cannot dispatch from cancelled/);

    // The explicit parent check also protects a historical row whose state was
    // restored to approved by an older build after revocation.
    const database = new DatabaseSync(path);
    database.prepare(`
      UPDATE provider_effect_operations
      SET state='approved', terminal_at=NULL WHERE operation_id=?
    `).run(operation.operationId);
    database.close();
    expect(() => broker.reserveDispatch(operation.operationId)).toThrow(ProviderEffectParentAuthorityError);
    expect(broker.get(operation.operationId)).toMatchObject({ state: "approved", dispatchAttempt: 0 });
    broker.close();
  });

  it("paginates every saved effect and counts an old unresolved operation authoritatively", () => {
    const root = mkdtempSync(join(tmpdir(), "morrow-effects-complete-list-"));
    roots.push(root);
    let instant = Date.parse("2026-09-13T00:00:00.000Z");
    const broker = new ProviderEffectBroker({
      path: join(root, "operations.sqlite3"),
      now: () => new Date(instant++),
    });
    const oldest = create(broker, {
      sourceOperationId: "operation:oldest-unresolved",
      readback: { tool: "canvas_page_get", arguments: { page_id: "42" }, expectedDigest: "9".repeat(64) },
    });
    broker.approve(oldest.operationId);
    broker.reserveDispatch(oldest.operationId);
    expect(broker.settleResponse(oldest.operationId, { upstreamResultDigest: "8".repeat(64) }).state)
      .toBe("awaiting_verification");
    for (let index = 0; index < 205; index += 1) {
      const operation = create(broker, { sourceOperationId: `operation:list-decoy-${index}` });
      broker.cancel(operation.operationId);
    }

    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = broker.listPage({ limit: 50, ...(cursor ? { cursor } : {}) });
      ids.push(...page.operations.map((operation) => operation.operationId));
      cursor = page.nextCursor || undefined;
      expect(page.hasMore).toBe(Boolean(cursor));
    } while (cursor);

    expect(ids).toHaveLength(206);
    expect(new Set(ids).size).toBe(206);
    expect(ids.at(-1)).toBe(oldest.operationId);
    expect(broker.stats()).toEqual({
      totalOperationCount: 206,
      unresolvedOperationCount: 1,
      appliedOrUnknownCount: 0,
      dispatchingCount: 0,
      needsCheckingCount: 1,
    });
    expect(() => broker.listPage({ cursor: Buffer.from('{"createdAt":"not-a-date","operationId":"op:bad"}').toString("base64url") }))
      .toThrow("operation list cursor is invalid");
    broker.close();
  });

  it("lists exactly the sent changes a check can revisit, newest first, and counts the same set", () => {
    const root = mkdtempSync(join(tmpdir(), "morrow-effects-needs-checking-"));
    roots.push(root);
    let instant = Date.parse("2026-09-20T00:00:00.000Z");
    const broker = new ProviderEffectBroker({
      path: join(root, "operations.sqlite3"),
      now: () => new Date(instant++),
    });
    // Never sent: it must be absent from the list and the count.
    const waiting = create(broker, { sourceOperationId: "operation:needs-waiting", authority: authorityForTarget("5") });
    // Sent, awaiting a fresh readback.
    const pending = create(broker, { sourceOperationId: "operation:needs-pending", authority: authorityForTarget("6") });
    broker.approve(pending.operationId);
    broker.reserveDispatch(pending.operationId);
    broker.settleResponse(pending.operationId, { upstreamResultDigest: "8".repeat(64) });
    // Sent, the provider effect is unknown.
    const unknown = create(broker, { sourceOperationId: "operation:needs-unknown", authority: authorityForTarget("7") });
    broker.approve(unknown.operationId);
    broker.reserveDispatch(unknown.operationId);
    broker.settleFailure(unknown.operationId, "provider response was lost", true);
    broker.cancel(waiting.operationId);

    const listed = broker.listNeedsChecking();
    expect(listed.map((record) => record.operationId)).toEqual([unknown.operationId, pending.operationId]);
    expect(listed.every((record) => record.dispatchAttempt > 0)).toBe(true);
    expect(broker.stats()).toMatchObject({
      unresolvedOperationCount: 2,
      appliedOrUnknownCount: 1,
      needsCheckingCount: 2,
    });
    expect(broker.listNeedsChecking(1).map((record) => record.operationId)).toEqual([unknown.operationId]);
    broker.close();
  });
});


describe("atomic approval groups", () => {
  it("does not approve a valid child when another child has expired", () => {
    let now = new Date("2026-10-03T00:00:00Z");
    const broker = new ProviderEffectBroker({ path: ":memory:", now: () => now });
    try {
      const valid = create(broker, { approvalTtlMs: 120_000 });
      const expired = create(broker, { approvalTtlMs: 60_000 });
      now = new Date("2026-10-03T00:01:00Z");
      expect(() => broker.approveAll([valid.operationId, expired.operationId])).toThrow("batch approval preview expired");
      expect([valid, expired].map((operation) => broker.get(operation.operationId).state)).toEqual(["awaiting_approval", "awaiting_approval"]);
      expect(() => broker.reserveDispatch(valid.operationId)).toThrow("operation cannot dispatch from awaiting_approval");
    } finally { broker.close(); }
  });

  it("leaves earlier grants untouched and creates none if another child changed state", () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    try {
      const waiting = create(broker);
      const approved = broker.approve(create(broker).operationId);
      expect(() => broker.approveAll([waiting.operationId, approved.operationId])).toThrow("operation cannot be approved from approved");
      expect(broker.get(waiting.operationId).approvalGrantDigest).toBeNull();
      expect(broker.get(approved.operationId).approvalGrantDigest).toBe(approved.approvalGrantDigest);
      const cancelled = broker.cancel(create(broker).operationId);
      expect(() => broker.approveAll([waiting.operationId, cancelled.operationId])).toThrow("operation cannot be approved from cancelled");
      expect(broker.get(waiting.operationId).state).toBe("awaiting_approval");
    } finally { broker.close(); }
  });
});

describe("honest write outcomes and sweeping every unresolved change", () => {
  function sentAwaitingReadback(broker: ProviderEffectBroker, target: string) {
    const authority = target.length === 64 ? { ...authorityForTarget("4"), targetSetDigest: target } : authorityForTarget(target);
    const operation = create(broker, { authority });
    broker.approve(operation.operationId);
    broker.reserveDispatch(operation.operationId);
    broker.settleResponse(operation.operationId, { upstreamResultDigest: "8".repeat(64) });
    return operation;
  }

  it("adds the verification effect column to a database written before it", () => {
    const root = mkdtempSync(join(tmpdir(), "morrow-effect-effect-"));
    roots.push(root);
    const path = join(root, "operations.sqlite3");
    writeCheckedLegacyEffectDatabase(path);
    const broker = new ProviderEffectBroker({ path });
    try {
      const columns = broker.list().map((record) => record.verificationEffect);
      expect(columns.every((value) => value === null)).toBe(true);
      const sent = sentAwaitingReadback(broker, "5");
      expect(broker.recordReadback(sent.operationId, "9".repeat(64), "verified", undefined, "changed"))
        .toMatchObject({ state: "verified", verificationStatus: "verified", verificationEffect: "changed" });
    } finally {
      broker.close();
    }
  });

  it("stores and returns each readback effect, and refuses an effect that contradicts the verdict", () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    try {
      const already = sentAwaitingReadback(broker, "5");
      expect(broker.recordReadback(already.operationId, "9".repeat(64), "verified", undefined, "already_matched"))
        .toMatchObject({ state: "verified", verificationEffect: "already_matched" });
      const notApplied = sentAwaitingReadback(broker, "6");
      expect(broker.recordReadback(notApplied.operationId, "9".repeat(64), "mismatch", undefined, "not_applied"))
        .toMatchObject({ state: "failed", verificationStatus: "mismatch", verificationEffect: "not_applied" });
      const diverged = sentAwaitingReadback(broker, "7");
      expect(broker.recordReadback(diverged.operationId, "9".repeat(64), "mismatch", undefined, "diverged"))
        .toMatchObject({ state: "failed", verificationEffect: "diverged" });
      const unconfirmed = sentAwaitingReadback(broker, "8");
      expect(() => broker.recordReadback(unconfirmed.operationId, "9".repeat(64), "unconfirmed", undefined, "changed"))
        .toThrow(/verified or mismatched readback/);
      expect(() => broker.recordReadback(unconfirmed.operationId, "9".repeat(64), "verified", undefined, "not_applied"))
        .toThrow(/requires a mismatched readback/);
    } finally {
      broker.close();
    }
  });

  it("releases the target of a change the read proved was not applied", () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    try {
      const holder = sentAwaitingReadback(broker, "5");
      const next = create(broker, { authority: authorityForTarget("5") });
      broker.approve(next.operationId);
      expect(() => broker.reserveDispatch(next.operationId)).toThrow(ProviderEffectTargetConflictError);
      broker.recordReadback(holder.operationId, "9".repeat(64), "mismatch", undefined, "not_applied");
      expect(broker.reserveDispatch(next.operationId)).toMatchObject({ state: "dispatching", dispatchAttempt: 1 });
    } finally {
      broker.close();
    }
  });

  it("pages past two hundred unresolved rows with an updated_at cursor", () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    try {
      const ids: string[] = [];
      for (let index = 0; index < 250; index += 1) {
        ids.push(sentAwaitingReadback(broker, index.toString(16).padStart(64, "0")).operationId);
      }
      const seen = new Set<string>();
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = broker.listNeedsCheckingPage({ limit: 40, ...(cursor ? { cursor } : {}) });
        for (const record of page.operations) seen.add(record.operationId);
        cursor = page.nextCursor ?? undefined;
        pages += 1;
      } while (cursor);
      expect(pages).toBeGreaterThan(1);
      expect(seen.size).toBe(250);
      expect([...seen].sort()).toEqual([...ids].sort());
    } finally {
      broker.close();
    }
  });
});

describe("restore points", () => {
  const readbackDigest = "e".repeat(64);
  function verifiedWithReadback(broker: ProviderEffectBroker, outcome: "verified" | "unconfirmed") {
    const record = create(broker);
    broker.approve(record.operationId);
    broker.reserveDispatch(record.operationId);
    broker.settleResponse(record.operationId, { upstreamResultDigest: "d".repeat(64) });
    return { operationId: record.operationId, outcome };
  }
  const pagePoint = {
    kind: "canvas_page_revision" as const,
    courseId: "42",
    pageId: "lesson",
    priorRevisionId: "3",
    createdRevisionId: "4",
  };
  const otherPagePoint = {
    kind: "canvas_page_revision" as const,
    courseId: "42",
    pageId: "lesson",
    priorRevisionId: "9",
    createdRevisionId: "10",
  };

  it("adds the restore columns to an older database and reads null for a record saved before them", () => {
    const root = mkdtempSync(join(tmpdir(), "morrow-effects-restore-migration-"));
    roots.push(root);
    const path = join(root, "operations.sqlite3");
    writeCheckedLegacyEffectDatabase(path);
    const broker = new ProviderEffectBroker({ path });
    try {
      expect(broker.get("op:legacy-uncertain").restorePoint).toBeNull();
    } finally {
      broker.close();
    }
  });

  it("writes a restore point once and never replaces it on a later check", () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    try {
      const { operationId, outcome } = verifiedWithReadback(broker, "unconfirmed");
      const first = broker.recordReadback(operationId, readbackDigest, outcome, undefined, undefined, pagePoint);
      expect(first.restorePoint).toEqual(pagePoint);
      const second = broker.recordReadback(operationId, readbackDigest, "verified", undefined, "changed", otherPagePoint);
      expect(second.restorePoint).toEqual(pagePoint);
    } finally {
      broker.close();
    }
  });

  it("refuses a restore point larger than 8 KB", () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    try {
      const { operationId, outcome } = verifiedWithReadback(broker, "unconfirmed");
      const fields: Record<string, string> = {};
      for (let index = 0; index < 400; index += 1) {
        fields[`field_${index}_long_name`] = "a".repeat(64);
      }
      expect(() => broker.recordReadback(operationId, readbackDigest, outcome, undefined, undefined, {
        kind: "fields",
        tool: "canvas_update_create_page_courses",
        target: { course_id: "42", url_or_id: "lesson" },
        fields,
      }, {
        schema: "morrow.canvas-result-binding-artifact-envelope.v1",
        ciphertext: "aGVsbG8",
        iv: "AAAAAAAAAAAAAAAA",
        tag: "AAAAAAAAAAAAAAAAAAAAAA",
      })).toThrow(/too large/u);
    } finally {
      broker.close();
    }
  });

  it("returns the encrypted restore binding only for a field restore point", () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    try {
      const { operationId, outcome } = verifiedWithReadback(broker, "unconfirmed");
      const envelope = {
        schema: "morrow.canvas-result-binding-artifact-envelope.v1",
        ciphertext: "aGVsbG8",
        iv: "AAAAAAAAAAAAAAAA",
        tag: "AAAAAAAAAAAAAAAAAAAAAA",
      };
      const settled = broker.recordReadback(operationId, readbackDigest, outcome, undefined, undefined, {
        kind: "fields",
        tool: "canvas_update_create_page_courses",
        target: { course_id: "42", url_or_id: "lesson" },
        fields: { wiki_page_title: "b".repeat(64) },
      }, envelope);
      expect(settled.restorePoint?.kind).toBe("fields");
      expect(broker.getRestoreBinding(operationId)).toEqual(envelope);
    } finally {
      broker.close();
    }
  });
});

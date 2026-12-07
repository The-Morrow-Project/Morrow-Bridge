import { fileURLToPath } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sha256Json, type JsonObject } from "@morrow/contracts";
import { parseGatewayConfig } from "../src/config.js";
import { MorrowRuntime } from "../src/morrow-runtime.js";
import { GatewayRuntime } from "../src/runtime.js";
import { LoopbackApprovalServer, operationStatus, reviewApprovalProof } from "../src/approval-server.js";
import type { ApprovalReviewContext } from "../src/approval-context.js";
import type { ApprovalReviewContext } from "../src/approval-context.js";
import { bridgeSignedPresence, reviewDocumentHeaders } from "./fixtures/review-approval.js";

function provenPage(server: LoopbackApprovalServer, target: string): Promise<Response> {
  return fetch(target, { headers: reviewDocumentHeaders(server, target) });
}

const fixturePath = fileURLToPath(new URL("./fixtures/fake-upstream.mjs", import.meta.url));

function config(options: { readonly delayMs?: number; readonly reconnectBackoffMs?: number } = {}) {
  return parseGatewayConfig({
    schema: "morrow.upstreams.v1",
    profile: "private-full",
    upstreams: [
      {
        id: "morrow-legacy",
        label: "Morrow legacy fixture",
        kind: "mcp-stdio",
        command: process.execPath,
        args: [fixturePath],
        env: {
          FAKE_SOURCE: "morrow-legacy",
          ...(options.delayMs ? { FAKE_DELAY_MS: String(options.delayMs) } : {}),
        },
        priority: 50,
        required: true,
        enabled: true,
        ...(options.reconnectBackoffMs ? {
          supervision: { startupAttempts: 1, reconnectAttempts: 1, initialBackoffMs: options.reconnectBackoffMs, maxBackoffMs: options.reconnectBackoffMs },
        } : {}),
        outputPrivacy: {
          canvas_page_get: {
            allowedFields: ["source", "course_id", "value", "page_id"],
            dataClass: "course",
            maxRecords: 10,
            maxBytes: 2_000,
            freeText: "deny",
            learnerTokens: false,
            artifactInspection: "deny",
          },
          morrow_legacy_only: {
            allowedFields: ["source", "tool", "value", "operation_id"],
            dataClass: "course",
            maxRecords: 10,
            maxBytes: 2_000,
            freeText: "deny",
            learnerTokens: false,
            artifactInspection: "deny",
          },
        },
      },
    ],
    filters: { excludePrefixes: [], excludeNames: [] },
    operationJournal: { path: ":memory:" },
    maxCatalogTools: 20,
  });
}

function operationId(result: JsonObject): string {
  const structured = result.structuredContent as { operationId?: unknown };
  if (typeof structured?.operationId !== "string") throw new Error("operation id missing");
  return structured.operationId;
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("operation did not reach its expected state");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("outer provider effects", () => {
  it("cancels before planning or source dispatch and keeps a post-dispatch abort uncertain", async () => {
    const runtime = await GatewayRuntime.connect(config({ delayMs: 200 }), { journalPath: ":memory:" });
    const request = (suffix: string) => ({
      value: suffix,
      course_id: "101",
      _morrow: { operation_id: `operation:cancel-${suffix}-1234` },
    });
    try {
      const beforePlan = new AbortController();
      beforePlan.abort();
      expect(await runtime.call("morrow_legacy_only", request("before-plan"), { signal: beforePlan.signal })).toMatchObject({
        isError: true,
        structuredContent: { data: { code: "request_cancelled_before_dispatch" } },
      });
      expect(runtime.operationList(200)).toMatchObject({ returned: 0, operations: [] });

      const planned = runtime.planOperation("morrow_legacy_only", request("before-send"));
      const plannedId = operationId(planned);
      runtime.approveOperation(plannedId);
      const beforeSend = new AbortController();
      beforeSend.abort();
      expect(await runtime.dispatchOperation(plannedId, { signal: beforeSend.signal })).toMatchObject({
        structuredContent: { effectState: "cancelled" },
      });
      expect(runtime.operationGet(plannedId)).toMatchObject({ state: "cancelled", dispatchAttempt: 0 });

      const possible = runtime.planOperation("morrow_legacy_only", request("after-send"));
      const possibleId = operationId(possible);
      runtime.approveOperation(possibleId);
      const afterSend = new AbortController();
      const running = runtime.dispatchOperation(possibleId, { signal: afterSend.signal });
      await waitUntil(() => runtime.effects.get(possibleId).state === "dispatching");
      afterSend.abort();
      await running;
      expect(runtime.operationGet(possibleId)).toMatchObject({
        state: "applied_or_unknown",
        attention: expect.arrayContaining(["provider_effect_may_have_landed"]),
      });
    } finally {
      await runtime.close();
    }
  }, 20_000);

  // A source process that closed is reconnected only after a backoff. A change approved in that gap
  // never leaves Morrow, so it is settled as not sent, and its target is not locked for a check.
  it("settles a change as not sent when its source disconnected before dispatch", async () => {
    const runtime = await GatewayRuntime.connect(config({ reconnectBackoffMs: 30_000 }), { journalPath: ":memory:" });
    try {
      const planned = runtime.planOperation("morrow_legacy_only", {
        value: "offline-source",
        course_id: "101",
        _morrow: { operation_id: "operation:offline-source-1234" },
      });
      const id = operationId(planned);
      runtime.approveOperation(id);
      const upstream = (runtime as unknown as { upstreams: ReadonlyMap<string, { health(): { connected: boolean } }> }).upstreams.get("morrow-legacy")!;
      await (upstream as unknown as { client: { close(): Promise<void> } }).client.close();
      expect(upstream.health().connected).toBe(false);

      const dispatched = await runtime.dispatchOperation(id);
      expect(dispatched.structuredContent).toMatchObject({ effectState: "failed" });
      const record = runtime.operationGet(id);
      expect(record.state).toBe("failed");
      expect(record.attention).not.toContain("provider_effect_may_have_landed");
    } finally {
      await runtime.close();
    }
  }, 20_000);

  it("pages every saved effect and reports complete health counts beyond the recent window", async () => {
    const runtime = await GatewayRuntime.connect(config(), { journalPath: ":memory:" });
    const request = (suffix: string) => ({
      value: suffix,
      course_id: "101",
      _morrow: { operation_id: `operation:page-${suffix}-1234` },
    });
    try {
      const oldest = runtime.planOperation("morrow_legacy_only", request("oldest-unresolved"));
      const oldestId = operationId(oldest);
      runtime.effects.approve(oldestId);
      runtime.effects.reserveDispatch(oldestId);
      runtime.effects.settleResponse(oldestId, { upstreamResultDigest: "a".repeat(64) });

      for (let index = 0; index < 205; index += 1) {
        const planned = runtime.planOperation("morrow_legacy_only", request(`decoy-${String(index).padStart(3, "0")}`));
        runtime.cancelOperation(operationId(planned));
      }

      const discovered = new Set<string>();
      let cursor: string | undefined;
      let firstPage = true;
      do {
        const page = runtime.operationList(50, cursor) as {
          returned: number;
          total: number;
          unresolved: number;
          hasMore: boolean;
          nextCursor: string | null;
          operations: Array<{ operationId: string }>;
        };
        expect(page.returned).toBeGreaterThan(0);
        expect(page.total).toBe(206);
        expect(page.unresolved).toBe(1);
        if (firstPage) expect(page.operations.map((operation) => operation.operationId)).not.toContain(oldestId);
        for (const operation of page.operations) {
          expect(discovered.has(operation.operationId)).toBe(false);
          discovered.add(operation.operationId);
        }
        cursor = page.nextCursor ?? undefined;
        firstPage = false;
        if (!page.hasMore) expect(page.nextCursor).toBeNull();
      } while (cursor);

      expect(discovered.size).toBe(206);
      expect(discovered.has(oldestId)).toBe(true);
      expect(runtime.effectHealth()).toMatchObject({
        totalOperationCount: 206,
        recentOperationCount: 200,
        recentCoverageComplete: false,
        unresolvedOperationCount: 1,
        appliedOrUnknownCount: 0,
        dispatchingCount: 0,
      });
      expect(() => runtime.operationList(50, "")).toThrow("operation list cursor is invalid");
    } finally {
      await runtime.close();
    }
  }, 20_000);

  it("allows maintenance with durable unresolved results but blocks active effects and batches beyond recent windows", async () => {
    const runtime = await MorrowRuntime.connect(config(), { statePath: ":memory:" });
    try {
      const durableEffect = runtime.gateway.planOperation("morrow_legacy_only", {
        value: "unresolved-before-terminal-history",
        course_id: "101",
        _morrow: { operation_id: "operation:maintenance-unresolved-before-history" },
      });
      const durableEffectId = operationId(durableEffect);
      runtime.gateway.effects.approve(durableEffectId);
      runtime.gateway.effects.reserveDispatch(durableEffectId);
      runtime.gateway.effects.settleFailure(durableEffectId, "provider response was lost", true);
      for (let index = 0; index < 205; index += 1) {
        const planned = runtime.gateway.planOperation("morrow_legacy_only", {
          value: `terminal-${String(index).padStart(3, "0")}`,
          course_id: "101",
          _morrow: { operation_id: `operation:maintenance-terminal-${String(index).padStart(3, "0")}` },
        });
        runtime.gateway.cancelOperation(operationId(planned));
      }
      expect(runtime.gateway.effectHealth()).toMatchObject({
        totalOperationCount: 206,
        recentCoverageComplete: false,
        unresolvedOperationCount: 1,
        appliedOrUnknownCount: 1,
        dispatchingCount: 0,
      });
      const approval = runtime as unknown as {
        approval: { setMaintenanceAdmission(open: boolean): void };
      };
      approval.approval.setMaintenanceAdmission(false);
      expect(runtime.maintenanceQuiescent()).toBe(true);

      const activeEffect = runtime.gateway.planOperation("morrow_legacy_only", {
        value: "dispatching",
        course_id: "102",
        _morrow: { operation_id: "operation:maintenance-dispatching" },
      });
      const activeEffectId = operationId(activeEffect);
      runtime.gateway.effects.approve(activeEffectId);
      runtime.gateway.effects.reserveDispatch(activeEffectId);
      expect(runtime.maintenanceQuiescent()).toBe(false);
      runtime.gateway.effects.settleFailure(activeEffectId, "provider refused before send", false);
      expect(runtime.maintenanceQuiescent()).toBe(true);

      const createStoredBatch = (suffix: string) => runtime.batches.create({
        batchId: `bat:maintenance-${suffix}`,
        name: `Maintenance ${suffix}`,
        mode: "read_only",
        catalogDigest: runtime.gateway.catalog.digest,
        concurrency: 1,
        children: [{
          childId: "read",
          courseId: "101",
          publicToolName: "morrow_legacy_only",
          sourceId: "morrow-legacy",
          sourceToolName: "morrow_legacy_only",
          readOnly: true,
          arguments: { value: suffix, course_id: "101" },
        }],
      });
      const blockingBatch = createStoredBatch("unresolved-before-history");
      for (let index = 0; index < 205; index += 1) {
        const terminal = createStoredBatch(`terminal-${String(index).padStart(3, "0")}`);
        runtime.batches.cancel(terminal.batch.batchId);
      }
      expect(runtime.batches.list(200)).toHaveLength(200);
      expect(runtime.batches.listNonterminal(0, 1).batches).toMatchObject([
        { batchId: blockingBatch.batch.batchId, state: "planned" },
      ]);
      expect(runtime.maintenanceQuiescent()).toBe(false);

      runtime.batches.cancel(blockingBatch.batch.batchId);
      expect(runtime.maintenanceQuiescent()).toBe(true);
    } finally {
      await runtime.close();
    }
  }, 30_000);

  it("plans, separately approves, dispatches once, verifies fresh evidence, and corrects with a new operation", async () => {
    const runtime = await GatewayRuntime.connect(config(), { journalPath: ":memory:" });
    try {
      const planned = await runtime.call("morrow_legacy_only", {
        value: "first",
        course_id: "101",
        _morrow: { operation_id: "operation:outer-1234" },
      });
      const id = operationId(planned);
      expect(planned.structuredContent).toMatchObject({
        schema: "morrow.result.v1",
        backend: "morrow-legacy",
        status: "awaiting_approval",
        phase: "planned",
        completeness: "complete",
        effectState: "awaiting_approval",
        verification: { status: "unconfirmed", evidence: [] },
        attention: [
          "Review and approve: morrow_legacy_only in course 101",
          `Call morrow_operation_wait with operation_id "${id}".`,
        ],
        limitations: [],
      });
      expect(runtime.operationGet(id)).toMatchObject({
        schema: "morrow.operation.v1",
        plan: { arguments: { value: "first", course_id: "101" } },
        readback: { tool: "morrow_route_embedded_readback" },
      });

      runtime.approveOperation(id);
      const dispatched = await runtime.dispatchOperation(id);
      expect(dispatched.structuredContent).toMatchObject({
        schema: "morrow.result.v1",
        effectState: "verified",
        verification: { status: "verified" },
        receipts: { dispatchAttempt: 1 },
      });
      const readsBeforeVerification = runtime.journal.health().totalOperations;
      expect(await runtime.verifyOperation(id)).toMatchObject({
        structuredContent: { effectState: "verified", verification: { status: "verified" } },
      });
      expect(runtime.journal.health().totalOperations).toBe(readsBeforeVerification);
      const replay = await runtime.dispatchOperation(id);
      expect(replay.isError).toBe(true);

      const correction = await runtime.undoOperation(id, "morrow_legacy_only", { value: "corrected", course_id: "101" });
      expect(correction.structuredContent).toMatchObject({
        schema: "morrow.result.v1",
        phase: "correction_planned",
        effectState: "awaiting_approval",
      });
      const correctionId = operationId(correction);
      expect(correctionId).not.toBe(id);
      expect(runtime.operationGet(correctionId)).toMatchObject({
        plan: { correctionOf: id, arguments: { value: "corrected", course_id: "101" } },
      });

      // A record still in review has nothing at the provider to correct.
      const pending = await runtime.call("morrow_legacy_only", { value: "pending", course_id: "102" });
      await expect(runtime.undoOperation(operationId(pending), "morrow_legacy_only", { value: "x", course_id: "102" }))
        .rejects.toThrow("Nothing changed on the learning platform");
    } finally {
      await runtime.close();
    }
  }, 20_000);

  it("refuses a caller-supplied readback on the MCP route and verifies only through the route's own read", async () => {
    const runtime = await GatewayRuntime.connect(config(), { journalPath: ":memory:" });
    try {
      const unrelated = { tool: "canvas_page_get", arguments: { course_id: "101" }, expected_digest: sha256Json({ source: "morrow-legacy", course_id: "101" }) };
      const refused = await runtime.call("morrow_legacy_only", { value: "self-certified", course_id: "101", _morrow: { readback: unrelated } });
      expect(refused.isError).toBe(true);
      expect(refused.structuredContent).toMatchObject({ phase: "rejected", data: { code: "caller_readback_refused" } });
      const refusedPlan = runtime.planOperation("morrow_legacy_only", { value: "self-certified", course_id: "101", _morrow: { readback: unrelated } });
      expect(refusedPlan.structuredContent).toMatchObject({ phase: "rejected", data: { code: "caller_readback_refused" } });
      expect(runtime.operationList(10)).toMatchObject({ returned: 0 });

      // Without a caller comparator the route's own read decides. A write the
      // source did not keep stays unconfirmed; one it kept verifies.
      const kept = await runtime.call("morrow_legacy_only", { value: "kept", course_id: "301" });
      const keptId = operationId(kept);
      expect(runtime.operationGet(keptId)).toMatchObject({ readback: { tool: "morrow_route_embedded_readback" } });
      runtime.approveOperation(keptId);
      expect((await runtime.dispatchOperation(keptId)).structuredContent).toMatchObject({ effectState: "verified", verification: { status: "verified" } });

      const lost = await runtime.call("morrow_legacy_only", { value: "lost", course_id: "302", note: "the source's read never returns this field" });
      const lostId = operationId(lost);
      runtime.approveOperation(lostId);
      expect((await runtime.dispatchOperation(lostId)).structuredContent).toMatchObject({
        phase: "readback_unconfirmed", effectState: "awaiting_verification", verification: { status: "unconfirmed" },
      });
      // Nothing was compared, so the record does not say the read disagreed.
      expect(runtime.operationGet(lostId)).toMatchObject({ verificationStatus: "unconfirmed", attention: ["readback_unavailable"] });

      // The source answers the write as done but keeps the earlier value. The read proves the
      // change did not save as approved, so the change failed and its target is free again.
      const other = await runtime.call("morrow_legacy_only", { value: "kept something else", course_id: "301" });
      const otherId = operationId(other);
      runtime.approveOperation(otherId);
      const mismatched = (await runtime.dispatchOperation(otherId)).structuredContent;
      expect(mismatched).toMatchObject({
        status: "failed", phase: "readback_mismatch", effectState: "failed", verification: { status: "mismatch" },
        attention: ["readback_did_not_match_frozen_comparator"],
      });
      expect(runtime.operationGet(otherId)).toMatchObject({ state: "failed", verificationStatus: "mismatch" });
      const retried = await runtime.call("morrow_legacy_only", { value: "kept again", course_id: "301" });
      runtime.approveOperation(operationId(retried));
      expect((await runtime.dispatchOperation(operationId(retried))).structuredContent).toMatchObject({ effectState: "verified" });
    } finally {
      await runtime.close();
    }
  }, 20_000);

  it("blocks an overlapping target across gateway instances while independent courses dispatch", async () => {
    const directory = await mkdtemp(join(tmpdir(), "morrow-effect-target-runtime-"));
    const journalPath = join(directory, "gateway.sqlite3");
    let first: GatewayRuntime | undefined;
    let second: GatewayRuntime | undefined;
    const plan = (runtime: GatewayRuntime, value: string, courseId: string, pageId: string) => runtime.planOperation("morrow_legacy_only", {
      value,
      course_id: courseId,
      page_id: pageId,
    });
    try {
      first = await GatewayRuntime.connect(config({ delayMs: 150 }), { journalPath });
      second = await GatewayRuntime.connect(config({ delayMs: 150 }), { journalPath });
      const firstId = operationId(plan(first, "first request value", "101", "88"));
      const sameTargetId = operationId(plan(second, "different request value", "101", "88"));
      const distinctTargetId = operationId(plan(second, "same course different page", "101", "89"));
      const differentCourseId = operationId(plan(second, "other course value", "102", "88"));
      expect(first.operationGet(firstId).targetIdentityDigest).toBe(second.operationGet(sameTargetId).targetIdentityDigest);
      expect(first.operationGet(firstId).targetIdentityDigest).not.toBe(second.operationGet(distinctTargetId).targetIdentityDigest);
      expect(first.operationGet(firstId).targetIdentityDigest).not.toBe(second.operationGet(differentCourseId).targetIdentityDigest);
      first.approveOperation(firstId);
      second.approveOperation(sameTargetId);
      second.approveOperation(distinctTargetId);
      second.approveOperation(differentCourseId);

      const firstDispatch = first.dispatchOperation(firstId);
      await waitUntil(() => first!.operationGet(firstId).state === "dispatching");
      const overlapping = await second.dispatchOperation(sameTargetId);
      expect(overlapping).toMatchObject({ isError: true });
      expect(second.operationGet(sameTargetId)).toMatchObject({ state: "approved" });

      const sameCourseDispatch = second.dispatchOperation(distinctTargetId);
      const independentDispatch = second.dispatchOperation(differentCourseId);
      await waitUntil(() => second!.operationGet(distinctTargetId).state === "dispatching");
      await waitUntil(() => second!.operationGet(differentCourseId).state === "dispatching");
      const [firstResult, sameCourseResult, independentResult] = await Promise.all([
        firstDispatch,
        sameCourseDispatch,
        independentDispatch,
      ]);
      expect(firstResult.isError).not.toBe(true);
      expect(sameCourseResult.isError).not.toBe(true);
      expect(independentResult.isError).not.toBe(true);

      expect((await second.dispatchOperation(sameTargetId)).isError).not.toBe(true);
    } finally {
      await second?.close();
      await first?.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 20_000);

  it("uses an isolated loopback approval service that is outside the MCP tool surface", async () => {
    const runtime = await MorrowRuntime.connect(config(), { statePath: ":memory:" });
    try {
      const planned = await runtime.gateway.call("morrow_legacy_only", {
        value: "approve-through-loopback",
        course_id: "101",
      });
      const id = operationId(planned);
      const structured = planned.structuredContent as { receipts?: { approvalUrl?: unknown } };
      const url = structured.receipts?.approvalUrl;
      expect(typeof url).toBe("string");
      const view = await fetch(url as string, { headers: reviewDocumentHeaders(runtime.approval, url as string) });
      const body = await view.text();
      expect(body).toContain('<article class="card">');
      expect(body).toContain('<header class="hero"><h1>');
      expect(body).toContain("Technical details");
      const nonce = /name="nonce" value="([^"]+)"/.exec(body)?.[1];
      const cookie = view.headers.get("set-cookie")?.split(";", 1)[0];
      expect(nonce).toBeTruthy();
      expect(cookie).toBeTruthy();
      const refused = await fetch(`${url}/approve`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", cookie: cookie! },
        body: new URLSearchParams({ nonce: nonce! }),
      });
      expect(refused.status).toBe(409);
      expect(runtime.gateway.operationGet(id)).toMatchObject({ state: "awaiting_approval" });

      const refreshed = await fetch(url as string, { headers: reviewDocumentHeaders(runtime.approval, url as string) });
      const refreshedBody = await refreshed.text();
      const validNonce = /name="nonce" value="([^"]+)"/.exec(refreshedBody)?.[1];
      const validCookie = refreshed.headers.get("set-cookie")?.split(";", 1)[0];
      const approval = await fetch(`${url}/approve`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie: validCookie!,
          origin: new URL(url as string).origin,
          referer: url as string,
        },
        body: new URLSearchParams({ nonce: validNonce!, presence: bridgeSignedPresence(runtime.approval, `${url}/approve`, validNonce!) }),
      });
      expect(approval.status).toBe(303);
      await expect.poll(() => runtime.gateway.operationGet(id).state).toBe("verified");
      const settled = await fetch(url as string, { headers: reviewDocumentHeaders(runtime.approval, url as string) });
      const settledBody = await settled.text();
      expect(settledBody).toContain("Canvas saved the change. Morrow checked the result.");
      expect(settledBody).not.toContain('<button class="approve"');
      expect(settledBody).not.toContain('name="nonce"');
      expect(settled.headers.get("set-cookie")).toBeNull();
      const stale = await fetch(`${url}/approve`, {
        method: "POST",
        headers: { accept: "text/html", "content-type": "application/x-www-form-urlencoded" },
      });
      expect(stale.status).toBe(409);
      const staleBody = await stale.text();
      expect(staleBody).toContain("Review unavailable");
      expect(staleBody).not.toContain("nonce");
    } finally {
      await runtime.close();
    }
  }, 20_000);

  it("keeps raw provider data out of loopback collections and technical details", async () => {
    const learnerMarker = "learner-private-marker-734a961d";
    const ordinaryChange = "Publish the course overview for Week 2.";
    const digest = "a".repeat(64);
    const snapshot: JsonObject = {
      schema: "morrow.operation.v1",
      operationId: "op:privacy-safe-1234",
      state: "awaiting_approval",
      verificationStatus: "unconfirmed",
      dispatchAttempt: 1,
      effectReceiptId: "effect:123e4567-e89b-12d3-a456-426614174000",
      requestDigest: digest,
      planDigest: "b".repeat(64),
      plan: {
        tool: "moodle_update_page",
        hiddenLearnerMarker: learnerMarker,
        arguments: {
          course_id: 2,
          module_id: 6,
          content: ordinaryChange,
          _morrow: { learnerMarker },
        },
        readback: {
          tool: "moodle_get_page",
          arguments: { learnerMarker },
          expectedDigest: "c".repeat(64),
        },
      },
      readback: {
        tool: "moodle_get_page",
        arguments: { learnerMarker },
        expectedDigest: "c".repeat(64),
      },
      forwardedRequest: { learnerMarker },
    };
    const approval = new LoopbackApprovalServer({
      operationGet: () => snapshot,
      operationList: () => ({ schema: "morrow.operations.list.v1", returned: 1, operations: [snapshot] }),
      operationReviewContext: async () => ({
        targets: [
          { field: "course_id", label: "Course", name: "Biology" },
          { field: "module_id", label: "Activity", name: "Week 2 overview" },
        ],
      }),
      approveOperation: () => snapshot,
      runApprovedOperation: async () => undefined,
      cancelOperation: () => snapshot,
      setApprovalBaseUrl: () => undefined,
    });
    try {
      const url = await approval.start();
      const presence = approval.approvalPresence;
      expect(presence).toBeTruthy();
      const collection = await (await fetch(`${url}/operations`, {
        headers: { "x-morrow-review-presence": reviewApprovalProof(presence!.key, "/operations", "list") },
      })).json() as JsonObject;
      const entry = (collection.operations as JsonObject[])[0]!;
      expect(collection).toMatchObject({
        schema: "morrow.approval-operations.list.v1",
        returned: 1,
        operations: [{
          operationId: "op:privacy-safe-1234",
          status: { state: "awaiting_approval", verification: "unconfirmed" },
          receipt: { dispatchAttempt: 1, effectReceiptId: "effect:123e4567-e89b-12d3-a456-426614174000" },
        }],
      });
      expect(entry).not.toHaveProperty("digests");
      expect(entry).not.toHaveProperty("plan");
      expect(entry).not.toHaveProperty("readback");
      expect(entry).not.toHaveProperty("forwardedRequest");
      expect(JSON.stringify(collection)).not.toContain(learnerMarker);

      const review = await (await provenPage(approval, `${url}/operations/op%3Aprivacy-safe-1234`)).text();
      const technical = review.slice(review.lastIndexOf("<details><summary>Technical details</summary>"));
      expect(review).toContain(ordinaryChange);
      expect(technical).not.toContain(learnerMarker);
      expect(technical).not.toContain('"plan"');
      expect(technical).not.toContain('"arguments"');
      expect(technical).not.toContain('"forwardedRequest"');
    } finally {
      await approval.close();
    }
  });

  it("shows a confirmed no-send failure without weakening uncertain result guidance", async () => {
    let snapshot: JsonObject = {
      operationId: "quiz-item",
      state: "awaiting_approval",
      plan: {
        tool: "canvas_update_quiz_item",
        arguments: {
          course_id: "42",
          assignment_id: "77",
          item_id: "10899365",
          item_entry_scoring_data: { value: "ribosomes" },
          _morrow: { source_binding_id: "canvas:test" },
        },
      },
    };
    const approval = new LoopbackApprovalServer({
      operationGet: () => snapshot,
      operationList: () => ({}),
      operationReviewContext: async () => ({
        targets: [
          { field: "course_id", label: "Course", name: "Intro to Biology" },
          { field: "assignment_id", label: "Quiz", name: "Cell Structure Check" },
          { field: "item_id", label: "Question", name: "Protein assembly" },
        ],
        question: {
          item_entry_title: "Protein assembly",
          item_entry_item_body: "Which structure directly assembles proteins?",
          item_entry_interaction_type_slug: "choice",
          item_entry_interaction_data: { choices: [{ id: "ribosomes", position: 1, item_body: "Ribosomes" }, { id: "mitochondria", position: 2, item_body: "Mitochondria" }] },
          item_entry_scoring_algorithm: "Equivalence",
          item_entry_scoring_data: { value: "mitochondria" },
        },
      }),
      approveOperation: () => snapshot,
      runApprovedOperation: async () => undefined,
      cancelOperation: () => snapshot,
      setApprovalBaseUrl: () => undefined,
    });
    try {
      const url = await approval.start();
      const review = await (await provenPage(approval, `${url}/operations/quiz-item`)).text();
      expect(review).toContain("Which structure directly assembles proteins?");
      expect(review).toContain("Current correct answer");
      expect(review).toContain("Proposed correct answer");
      expect(review).toContain("Only the answer key is in this request");
      expect(review).not.toContain("More question settings");

      snapshot = {
        operationId: "quiz-item",
        state: "awaiting_approval",
        plan: {
          tool: "canvas_update_quiz_item",
          arguments: {
            course_id: "42",
            assignment_id: "77",
            item_id: "10899365",
            item_entry_scoring_data: { value: "ribosomes" },
            item_points_possible: 2,
            _morrow: { source_binding_id: "canvas:test" },
          },
        },
      };
      const mixed = await (await provenPage(approval, `${url}/operations/mixed`)).text();
      expect(mixed).toContain("<strong>2</strong> points");
      expect(mixed).not.toContain("Only the answer key is in this request");

      snapshot = {
        state: "failed",
        attention: ["dispatch_failed_before_send"],
        plan: { tool: "canvas_update_create_page_courses", arguments: {} },
      };
      const noSend = await (await provenPage(approval, `${url}/operations/no-send`)).text();
      expect(noSend).toContain("No change was sent");
      expect(noSend).toContain("read the latest Canvas content and prepare a new review");
      expect(noSend).not.toContain("This request did not finish");

      // A read that proved the saved result differs is a failure of its own, not a change that was
      // never sent and not one that still needs checking.
      snapshot = {
        state: "failed",
        verificationStatus: "mismatch",
        attention: ["readback_did_not_match_frozen_comparator"],
        plan: { tool: "moodle_update_page", arguments: {} },
      };
      const savedOtherwise = await (await provenPage(approval, `${url}/operations/saved-otherwise`)).text();
      expect(savedOtherwise).toContain("Did not save as approved");
      expect(savedOtherwise).toContain("Moodle does not hold the result you approved");
      expect(savedOtherwise).not.toContain("No change was sent");
      expect(savedOtherwise).not.toContain("Needs checking");
      expect(operationStatus("failed", "Canvas", "mismatch")).toBe("Did not save as approved");
      expect(operationStatus("failed", "Canvas")).toBe("Did not finish");
      expect(operationStatus("awaiting_verification", "Canvas", "unconfirmed")).toBe("Needs checking");

      snapshot = {
        state: "applied_or_unknown",
        attention: ["provider_effect_may_have_landed"],
        plan: { tool: "canvas_update_create_page_courses", arguments: {} },
      };
      const uncertain = await (await provenPage(approval, `${url}/operations/uncertain`)).text();
      expect(uncertain).toContain("Canvas may have received the changes");
      expect(uncertain).not.toContain("No change was sent");

      snapshot = {
        state: "approved",
        attention: ["provider_effect_target_conflict"],
        plan: { tool: "moodle_create_resource_file", arguments: {} },
      };
      const blocked = await (await provenPage(approval, `${url}/operations/blocked-target`)).text();
      expect(blocked).toContain("Check earlier change");
      expect(blocked).toContain("Morrow has not sent this change");
      expect(blocked).toContain("same target");
      expect(blocked).not.toContain("Your approval was saved, but this request is not running");

      snapshot = {
        state: "approved",
        attention: ["provider_effect_target_scope_unknown"],
        plan: { tool: "canvas_update_create_page_courses", arguments: {} },
      };
      const historicalScopeBlocked = await (await provenPage(approval, `${url}/operations/blocked-historical-scope`)).text();
      expect(historicalScopeBlocked).toContain("Check earlier change");
      expect(historicalScopeBlocked).toContain("An earlier change from an older Morrow version is still unresolved");
      expect(historicalScopeBlocked).toContain("Morrow has not sent this change");
      expect(historicalScopeBlocked).not.toContain("same target");
    } finally {
      await approval.close();
    }

    let missingMove: JsonObject = {
      operationId: "moodle-move-missing",
      state: "awaiting_approval",
      plan: { tool: "moodle_move_activity", arguments: { course_id: 2, module_id: 8, target_section_id: 4, expected_digest: "e".repeat(64), _morrow: { source_binding_id: "moodle:demo:2" } } },
    };
    const missingApproval = new LoopbackApprovalServer({
      operationGet: () => missingMove,
      operationList: () => ({}),
      operationReviewContext: async () => ({ targets: [{ field: "course_id", label: "Course", name: "Biology" }, { field: "module_id", label: "Activity", name: "Evidence notebook" }, { field: "target_section_id", label: "Destination section", name: "Week 2" }] }),
      approveOperation: () => missingMove,
      runApprovedOperation: async () => undefined,
      cancelOperation: () => missingMove,
      setApprovalBaseUrl: () => undefined,
      batchApprovalGet: () => missingMove,
    });
    try {
      const url = await missingApproval.start();
      const review = await (await provenPage(missingApproval, `${url}/operations/moodle-move-missing`)).text();
      expect(review).toContain("Morrow could not identify the course or a selected item in Moodle.");
      expect(review).not.toContain('class="approve"');
      missingMove = { ...missingMove, state: "verified" };
      const verified = await (await provenPage(missingApproval, `${url}/operations/moodle-move-verified`)).text();
      expect(verified).not.toContain("Earlier values are not available in this review.");
    } finally {
      await missingApproval.close();
    }
  });

  it("offers approval for every Canvas change whose review names what it touches", async () => {
    let review: ApprovalReviewContext = { targets: [{ field: "id", label: "Quiz", name: "MORROW quiz" }] };
    const snapshot: JsonObject = {
      operationId: "canvas-quiz-delete",
      state: "awaiting_approval",
      plan: { tool: "canvas_delete_quiz", risk: { approvalClass: "destructive" }, arguments: { course_id: "1001", id: "338137", _morrow: { source_binding_id: "canvas:demo" } } },
    };
    const approval = new LoopbackApprovalServer({
      operationGet: () => snapshot,
      operationList: () => ({}),
      operationReviewContext: async () => review,
      approveOperation: () => snapshot,
      runApprovedOperation: async () => undefined,
      cancelOperation: () => snapshot,
      setApprovalBaseUrl: () => undefined,
    });
    try {
      const url = await approval.start();
      const named = await (await provenPage(approval, `${url}/operations/canvas-quiz-delete`)).text();
      expect(named).toContain("MORROW quiz");
      expect(named).toContain('class="approve danger"');

      // A change that reaches no named object is still the person's to approve:
      // the page shows the exact request it will send.
      review = { targets: [] };
      const plain = await (await provenPage(approval, `${url}/operations/canvas-quiz-delete`)).text();
      expect(plain).toContain('class="approve danger"');
      expect(plain).toContain("338137");

      review = { targets: [], unnamed: true };
      const held = await (await provenPage(approval, `${url}/operations/canvas-quiz-delete`)).text();
      expect(held).toContain("Morrow could not identify the course or a selected item in Canvas.");
      expect(held).not.toContain('class="approve"');

      // Canvas answered and no longer holds the item: renaming a Page changes its
      // Canvas address, so a change prepared against the old one names nothing.
      // Telling the person to check their connection would send them to fix
      // something that is not broken.
      review = { targets: [{ field: "id", label: "Quiz", name: "", state: "absent" }] };
      const absent = await (await provenPage(approval, `${url}/operations/canvas-quiz-delete`)).text();
      expect(absent).toContain("Canvas does not have the item this change names.");
      expect(absent).toContain("ask Morrow to read the latest Canvas content");
      expect(absent).not.toContain("Check your Canvas connection");
      expect(absent).not.toContain('class="approve"');

      // A reading that never reached Canvas still says so.
      review = { targets: [{ field: "id", label: "Quiz", name: "" }] };
      const unreadable = await (await provenPage(approval, `${url}/operations/canvas-quiz-delete`)).text();
      expect(unreadable).toContain("Check your Canvas connection");
      expect(unreadable).not.toContain('class="approve"');
    } finally {
      await approval.close();
    }
  });

  it("renders Moodle browser reviews with formatted content, civil dates, and visibility decisions", async () => {
    const children = [
      {
        operation: {
          operationId: "moodle-page",
          state: "awaiting_approval",
          plan: { tool: "moodle_update_page", arguments: { course_id: 2, module_id: 6, content: "<h2>Week 1 reading</h2><script>ignored()</script>", expected_digest: "a".repeat(64), _morrow: { source_binding_id: "moodle:demo:2" } } },
        },
      },
      {
        operation: {
          operationId: "moodle-assignment",
          state: "awaiting_approval",
          plan: { tool: "moodle_update_assignment", arguments: { course_id: 2, module_id: 7, due_date: { year: 2027, month: 5, day: 14, hour: 15, minute: 45 }, expected_digest: "b".repeat(64), _morrow: { source_binding_id: "moodle:demo:2" } } },
        },
      },
      {
        operation: {
          operationId: "moodle-visibility",
          state: "awaiting_approval",
          plan: { tool: "moodle_hide_section", arguments: { course_id: 2, section_id: 3, expected_digest: "c".repeat(64), _morrow: { source_binding_id: "moodle:demo:2" } } },
        },
      },
      {
        operation: {
          operationId: "moodle-move",
          state: "awaiting_approval",
          plan: { tool: "moodle_move_activity", arguments: { course_id: 2, module_id: 8, target_section_id: 4, expected_digest: "d".repeat(64), _morrow: { source_binding_id: "moodle:demo:2" } } },
        },
      },

    ];
    const snapshot: JsonObject = { batch: { state: "planned" }, children, totalChildren: children.length };
    const contexts: Record<string, ApprovalReviewContext> = {
      "moodle-page": {
        targets: [{ field: "course_id", label: "Course", name: "Biology" }, { field: "module_id", label: "Activity", name: "Week 1 page" }],
        current: { content: "<p>Old reading</p>" },
      },
      "moodle-assignment": {
        targets: [{ field: "course_id", label: "Course", name: "Biology" }, { field: "module_id", label: "Activity", name: "Course reflection" }],
        current: { due_date: { year: 2027, month: 5, day: 7, hour: 9, minute: 0 } },
      },
      "moodle-visibility": {
        targets: [{ field: "course_id", label: "Course", name: "Biology" }, { field: "section_id", label: "Section", name: "Week 1" }],
        current: { visible: true },
      },
      "moodle-move": {
        targets: [{ field: "course_id", label: "Course", name: "Biology" }, { field: "module_id", label: "Activity", name: "Evidence notebook" }, { field: "target_section_id", label: "Destination section", name: "Section 2: New section" }],
        current: { current_section: "Section 1: New section" },
      },

    };
    const approval = new LoopbackApprovalServer({
      operationGet: () => snapshot,
      operationList: () => ({}),
      operationReviewContext: async (operationId) => contexts[operationId] || { targets: [] },
      approveOperation: () => snapshot,
      runApprovedOperation: async () => undefined,
      cancelOperation: () => snapshot,
      setApprovalBaseUrl: () => undefined,
      batchApprovalGet: () => snapshot,
    });
    try {
      const url = await approval.start();
      const review = await (await provenPage(approval, `${url}/batches/moodle-review`)).text();
      const displayed = review.slice(0, review.lastIndexOf("<details><summary>Technical details"));
      expect(displayed).toContain("Edit Page");
      expect(displayed).toContain('aria-label="Content preview"');
      expect(displayed).toContain("Week 1 reading");
      expect(displayed).not.toContain("ignored()");
      expect(displayed).toContain("May 14, 2027, 3:45 PM");
      expect(displayed).toContain("Moodle user’s configured time zone");
      expect(displayed).not.toContain("&quot;year&quot;");
      expect(displayed).toContain("Hide section");
      expect(displayed).toContain("This will hide the section and its activities from learners.");
      expect(displayed).toContain("Evidence notebook · Section 2: New section");
      expect(displayed).toContain("Evidence notebook");
      expect(displayed).toContain("Section 2: New section");
      expect(displayed).toContain("<dt>From section</dt><dd>Section 1: New section</dd>");
      expect(displayed).toContain("This moves the activity to the end of the selected destination section. Morrow checks that its visibility and access stay unchanged.");
      expect(displayed).toContain("Visible to learners");
      expect(displayed).toContain("Keep your assistant and Chrome open while Morrow works.");
    } finally {
      await approval.close();
    }
  });

  it("renders gradebook rename details and withholds Apply when fresh targets are missing", async () => {
    const snapshot: JsonObject = {
      operationId: "moodle-grade-item", state: "awaiting_approval",
      plan: { tool: "moodle_update_grade_item", arguments: { course_id: 5, grade_item_id: 4, item_name: "Morrow gradebook check renamed", expected_digest: "a".repeat(64), _morrow: { source_binding_id: "moodle:demo:5" } } },
    };
    let context: ApprovalReviewContext = {
      targets: [{ field: "course_id", label: "Course", name: "Moodle Biology" }, { field: "grade_item_id", label: "Manual grade item", name: "Morrow gradebook check" }],
      current: { gradebook_current_name: "Morrow gradebook check" },
    };
    const approval = new LoopbackApprovalServer({
      operationGet: () => snapshot,
      operationList: () => ({}),
      operationReviewContext: async () => context,
      approveOperation: () => snapshot,
      runApprovedOperation: async () => undefined,
      cancelOperation: () => snapshot,
      setApprovalBaseUrl: () => undefined,
    });
    try {
      const url = await approval.start();
      const review = await (await provenPage(approval, `${url}/operations/moodle-grade-item`)).text();
      expect(review).toContain("Rename grade item?");
      expect(review).toContain("Moodle Biology");
      expect(review).toContain("Morrow gradebook check");
      expect(review).toContain("<dt>Current name</dt><dd>Morrow gradebook check</dd>");
      expect(review).toContain("<dt>New name</dt><dd>Morrow gradebook check renamed</dd>");
      expect(review).toContain("does not read or change learner grades or grade values");
      expect(review).toContain('class="approve"');

      context = { targets: [], unnamed: true };
      const blocked = await (await provenPage(approval, `${url}/operations/moodle-grade-item`)).text();
      expect(blocked).toContain("Morrow could not identify the course or a selected item in Moodle.");
      expect(blocked).not.toContain('class="approve"');
    } finally {
      await approval.close();
    }
  });
});

describe("Page-create restore", () => {
  it("plans a Page-create restore instead of failing operation_unavailable", async () => {
    const runtime = await GatewayRuntime.connect(config(), { journalPath: ":memory:" });
    try {
      const internals = runtime as unknown as Record<string, any>;
      internals.toolByPublicName.set("canvas_delete_page_courses", { publicName: "canvas_delete_page_courses", annotations: {} });
      const broker = internals.effects;
      const record = broker.create({
        publicToolName: "canvas_create_page_courses",
        sourceId: "canvas-connector",
        sourceToolName: "canvas_create_page_courses",
        catalogDigest: "a".repeat(64),
        request: { course_id: "42", wiki_page_title: "New page" },
        forwardedRequest: { course_id: "42", wiki_page_title: "New page", _morrow: { operation_id: "operation:page-create-restore" } },
        sourceOperationId: "operation:page-create-restore",
        authority: {
          profileDigest: "1".repeat(64),
          actorDigest: "2".repeat(64),
          providerPrincipalDigest: "3".repeat(64),
          connectionGeneration: 1,
          catalogDigest: "a".repeat(64),
          approvalClass: "standard",
          targetSetDigest: "4".repeat(64),
        },
      });
      broker.approve(record.operationId);
      broker.reserveDispatch(record.operationId);
      broker.settleResponse(record.operationId, { upstreamResultDigest: "a".repeat(64) });
      broker.recordReadback(record.operationId, "b".repeat(64), "verified", undefined, "changed", {
        kind: "created_object",
        tool: "canvas_delete_page_courses",
        target: "new-page-url",
      });
      let captured: JsonObject | undefined;
      internals.prepareEffectAuthority = async () => ({ authorization: { kind: "review" } });
      internals.planOperationWithControls = async (
        tool: string,
        _mapping: unknown,
        supplied: { request: JsonObject },
        authorization: { kind: string },
      ) => {
        captured = { tool, request: supplied.request, authorization: authorization.kind };
        return { structuredContent: { operationId: "op:restored-page-create" } };
      };
      const planned = await runtime.restoreOperation(record.operationId);
      expect(captured).toMatchObject({
        tool: "canvas_delete_page_courses",
        authorization: "review",
        request: { course_id: "42", url_or_id: "new-page-url" },
      });
      expect((planned.structuredContent as JsonObject).operationId).toBe("op:restored-page-create");
    } finally {
      await runtime.close();
    }
  }, 20_000);
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ProviderEffectBroker,
  ProviderEffectTargetConflictError,
  type EffectOperationRecord,
} from "@morrow/operation-journal";
import { GatewayRuntime } from "../src/runtime.js";

let sequence = 0;
const digest = (seed: number) => seed.toString(16).padStart(64, "0");

function authorityFor(target: string) {
  return {
    profileDigest: "1".repeat(64),
    actorDigest: "2".repeat(64),
    providerPrincipalDigest: "3".repeat(64),
    connectionGeneration: 1,
    catalogDigest: "a".repeat(64),
    approvalClass: "standard",
    targetSetDigest: target,
  } as const;
}

function sent(broker: ProviderEffectBroker, target: string): EffectOperationRecord {
  const operation = broker.create({
    publicToolName: "canvas_update_page",
    sourceId: "canvas-connector-a",
    sourceToolName: "canvas_update_page",
    catalogDigest: "a".repeat(64),
    request: { course_id: "42", url_or_id: `page-${++sequence}` },
    forwardedRequest: { course_id: "42", url_or_id: `page-${sequence}` },
    sourceOperationId: `operation:settle-${sequence}`,
    authority: authorityFor(target),
  });
  broker.approve(operation.operationId);
  broker.reserveDispatch(operation.operationId);
  broker.settleResponse(operation.operationId, { upstreamResultDigest: "8".repeat(64) });
  return operation;
}

interface FakeRuntime {
  effects: ProviderEffectBroker;
  settleSweep: unknown;
  settleAgain: boolean;
  settleNextOptions: unknown;
  settleProgress: Map<string, unknown>;
  capabilityCloseReadsBack: () => boolean;
  reconcileOperation: (operationId: string) => Promise<unknown>;
  settleUnresolved: (trigger: string, options?: { connectionGeneration?: number; limit?: number }) => Promise<{
    checked: number; settled_verified: number; settled_failed: number; still_unresolved: number;
  }>;
  reserveEffectDispatch: (
    operationId: string,
    authority: unknown,
    options: unknown,
  ) => Promise<EffectOperationRecord>;
}

function fakeRuntime(broker: ProviderEffectBroker, reconcile: (operationId: string) => Promise<unknown>): FakeRuntime {
  const runtime = Object.create(GatewayRuntime.prototype) as FakeRuntime;
  runtime.effects = broker;
  runtime.settleSweep = null;
  runtime.settleAgain = false;
  runtime.settleNextOptions = null;
  runtime.settleProgress = new Map();
  runtime.capabilityCloseReadsBack = () => true;
  runtime.reconcileOperation = reconcile;
  // Every path that could send a write is a stub that fails the test if used.
  const writeStub = () => { throw new Error("a sweep must never send a write"); };
  Object.assign(runtime, {
    callSourceOwned: async () => writeStub(),
    call: async () => writeStub(),
    dispatchOperation: async () => writeStub(),
  });
  return runtime;
}

describe("V-6 unresolved changes settle themselves", () => {
  it("checks every unresolved change and settles the ones a fresh read proves", async () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    try {
      const operations = [sent(broker, digest(1)), sent(broker, digest(2)), sent(broker, digest(3))];
      const settled = new Set([operations[0]!.operationId, operations[1]!.operationId]);
      const runtime = fakeRuntime(broker, async (operationId) => {
        broker.recordReadback(operationId, "9".repeat(64), settled.has(operationId) ? "verified" : "unconfirmed");
        return {};
      });
      const counts = await runtime.settleUnresolved("test");
      expect(counts).toEqual({ checked: 3, settled_verified: 2, settled_failed: 0, still_unresolved: 1 });
      expect(broker.get(operations[2]!.operationId).state).toBe("awaiting_verification");
    } finally {
      broker.close();
    }
  });

  it("pages past two hundred unresolved rows instead of checking only the newest", async () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    try {
      const ids = new Set<string>();
      for (let index = 0; index < 250; index += 1) ids.add(sent(broker, digest(index + 1)).operationId);
      const checked: string[] = [];
      const runtime = fakeRuntime(broker, async (operationId) => {
        checked.push(operationId);
        broker.recordReadback(operationId, "9".repeat(64), "unconfirmed");
        return {};
      });
      const counts = await runtime.settleUnresolved("test");
      expect(counts.checked).toBe(250);
      expect(new Set(checked)).toEqual(ids);
    } finally {
      broker.close();
    }
  });

  it("runs one sweep at a time and runs again when another trigger arrives during it", async () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    try {
      sent(broker, digest(1));
      let checks = 0;
      let release: (() => void) | null = null;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const runtime = fakeRuntime(broker, async (operationId) => {
        checks += 1;
        if (checks === 1) await gate;
        broker.recordReadback(operationId, `${checks}`.repeat(64).slice(0, 64), "unconfirmed");
        return {};
      });
      const first = runtime.settleUnresolved("runtime_start", { connectionGeneration: 1 });
      // The second trigger joins the running sweep instead of starting a second one.
      const second = runtime.settleUnresolved("bridge_reconnect", { connectionGeneration: 2 });
      await Promise.resolve();
      expect(checks).toBe(1);
      release!();
      const [a, b] = await Promise.all([first, second]);
      expect(a).toEqual(b);
      // The joined trigger asked for another run, and the newer connection
      // generation makes the unchanged reading check again.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(checks).toBe(2);
    } finally {
      broker.close();
    }
  });

  it("checks an unchanged operation only once while nothing else changes", async () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    try {
      sent(broker, digest(1));
      let checks = 0;
      const runtime = fakeRuntime(broker, async (operationId) => {
        checks += 1;
        broker.recordReadback(operationId, "9".repeat(64), "unconfirmed");
        return {};
      });
      expect((await runtime.settleUnresolved("test", { connectionGeneration: 3 })).checked).toBe(1);
      expect((await runtime.settleUnresolved("test", { connectionGeneration: 3 })).checked).toBe(0);
      expect((await runtime.settleUnresolved("test", { connectionGeneration: 4 })).checked).toBe(1);
      expect(checks).toBe(2);
    } finally {
      broker.close();
    }
  });

  it("settles a blocking change once, then retries the reservation without a person", async () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    try {
      const blocker = sent(broker, digest(1));
      const next = broker.create({
        publicToolName: "canvas_update_page",
        sourceId: "canvas-connector-a",
        sourceToolName: "canvas_update_page",
        catalogDigest: "a".repeat(64),
        request: { course_id: "42", url_or_id: "page-next" },
        forwardedRequest: { course_id: "42", url_or_id: "page-next" },
        sourceOperationId: "operation:settle-next",
        authority: authorityFor(digest(1)),
      });
      broker.approve(next.operationId);
      let reconciling: string | null = null;
      const runtime = fakeRuntime(broker, async (operationId) => {
        reconciling = operationId;
        broker.recordReadback(operationId, "9".repeat(64), "verified");
        return {};
      });
      const reserved = await runtime.reserveEffectDispatch(next.operationId, undefined, {});
      expect(reconciling).toBe(blocker.operationId);
      expect(reserved).toMatchObject({ state: "dispatching", operationId: next.operationId });
      expect(broker.get(blocker.operationId).state).toBe("verified");
    } finally {
      broker.close();
    }
  });

  it("keeps the refusal when the blocking change cannot be settled, and never sends a write", async () => {
    const broker = new ProviderEffectBroker({ path: ":memory:" });
    try {
      const blocker = sent(broker, digest(1));
      const next = broker.create({
        publicToolName: "canvas_update_page",
        sourceId: "canvas-connector-a",
        sourceToolName: "canvas_update_page",
        catalogDigest: "a".repeat(64),
        request: { course_id: "42", url_or_id: "page-next" },
        forwardedRequest: { course_id: "42", url_or_id: "page-next" },
        sourceOperationId: "operation:settle-next-2",
        authority: authorityFor(digest(1)),
      });
      broker.approve(next.operationId);
      const runtime = fakeRuntime(broker, async (operationId) => {
        broker.recordReadback(operationId, "9".repeat(64), "unconfirmed");
        return {};
      });
      await expect(runtime.reserveEffectDispatch(next.operationId, undefined, {})).rejects.toBeInstanceOf(
        ProviderEffectTargetConflictError,
      );
      expect(broker.get(blocker.operationId).state).toBe("awaiting_verification");
      expect(broker.get(next.operationId)).toMatchObject({ state: "approved", dispatchAttempt: 0 });
    } finally {
      broker.close();
    }
  });

  it("keeps internal operation ids out of the person-facing conflict text", () => {
    const source = readFileSync(new URL("../src/runtime.ts", import.meta.url), "utf8");
    const start = source.indexOf("text: targetConflict");
    expect(start).toBeGreaterThanOrEqual(0);
    const block = source.slice(start, start + 600);
    const personText = /text:\s*targetConflict\s*\? `([^`]*)`/s.exec(block)?.[1];
    expect(personText, "the conflict refusal text is present").toBeTruthy();
    expect(personText).not.toMatch(/\$\{blockingOperationId\}/);
    expect(personText).not.toMatch(/\bop:/);
    expect(personText).not.toMatch(/operation_id/);
    expect(personText).toContain("Open the earlier change to check it");
    // The id the person cannot act on stays in structured content only.
    expect(source).toContain("blockingOperationId,");
  });
});

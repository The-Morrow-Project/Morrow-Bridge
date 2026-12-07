import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { sha256Json } from "@morrow/contracts";
import {
  DurableBatchStore,
  resolveBatchCourseSet,
  runBatchWindow,
} from "../src/public.js";

const catalogDigest = "a".repeat(64);
const profileDigest = "b".repeat(64);

function readChild(index: number) {
  return {
    childId: `course:${index}`,
    courseId: String(index),
    publicToolName: "canvas_page_get",
    sourceId: "example-platform",
    sourceToolName: "canvas_page_get",
    readOnly: true,
    arguments: { course_id: String(index) },
  };
}

function readBatch(store: DurableBatchStore, count: number, courseCount = count) {
  return store.create({
    name: `Read ${count} courses`,
    mode: "read_only",
    catalogDigest,
    concurrency: 8,
    operationFamily: "course_read",
    profileDigest,
    expiresAt: "2030-01-01T00:00:00.000Z",
    courseSet: {
      source: "explicit",
      courseIds: Array.from({ length: courseCount }, (_, index) => String(index + 1)),
      complete: true,
      paginationComplete: true,
    },
    children: Array.from({ length: count }, (_, index) => readChild(index + 1)),
  });
}

describe("BAT durable batch requirements", () => {
  it("retains a scope above 10000 courses while bounding operations separately", () => {
    expect(resolveBatchCourseSet({ source: "explicit", courseIds: Array.from({ length: 12_001 }, (_, index) => String(index + 1)), complete: true, paginationComplete: true }).courseIds).toHaveLength(12_001);
  });
  it("BAT-01 freezes the 25-course course set and complete manifest facts", () => {
    const store = new DurableBatchStore({ path: ":memory:", encryptionKey: randomBytes(32) });
    const created = readBatch(store, 25);
    expect(created.manifest).toMatchObject({
      schema: "morrow.batch-manifest.v2",
      operationFamily: "course_read",
      profileDigest,
      approvalCoverageChildCount: 25,
      requestEstimate: 25,
      courseSet: { complete: true, courseIds: Array.from({ length: 25 }, (_, index) => String(index + 1)) },
    });
    expect(created.manifest.children).toHaveLength(25);
    expect(created.batch.manifestDigest).toBe(sha256Json(created.manifest));
    store.close();
  });

  it("persists the frozen manifest only as authenticated ciphertext", () => {
    const directory = mkdtempSync(join(tmpdir(), "morrow-frozen-manifest-"));
    const path = join(directory, "morrow.sqlite3");
    const key = randomBytes(32);
    try {
      const store = new DurableBatchStore({ path, encryptionKey: key });
      const created = store.create({
        name: "Encrypted manifest",
        mode: "read_only",
        catalogDigest,
        concurrency: 1,
        operationFamily: "private-manifest-marker",
        profileDigest,
        expiresAt: "2030-01-01T00:00:00.000Z",
        courseSet: {
          source: "explicit",
          courseIds: ["private-course-marker"],
          complete: true,
          paginationComplete: true,
        },
        children: [{ ...readChild(1), courseId: "private-course-marker", arguments: { course_id: "private-course-marker" } }],
      });
      store.close();
      expect(readFileSync(path).includes(Buffer.from("private-manifest-marker"))).toBe(false);
      expect(readFileSync(path).includes(Buffer.from("private-course-marker"))).toBe(false);

      const reopened = new DurableBatchStore({ path, encryptionKey: key });
      expect(reopened.getManifest(created.batch.batchId).operationFamily).toBe("private-manifest-marker");
      reopened.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("encrypts a retained child result and rejects a tampered authenticated readback", () => {
    const directory = mkdtempSync(join(tmpdir(), "morrow-retained-result-"));
    const path = join(directory, "morrow.sqlite3");
    const key = randomBytes(32);
    try {
      const store = new DurableBatchStore({ path, encryptionKey: key });
      const created = readBatch(store, 1);
      store.beginRun(created.batch.batchId, catalogDigest, {
        courseSetDigest: created.manifest.courseSet.digest,
        profileDigest,
      });
      const [child] = store.claimPending(created.batch.batchId, 1);
      expect(child).toBeDefined();
      const resultPayload = {
        schema: "morrow.course-audit.v1",
        status: "evidence_incomplete",
        retained_text: "private-retained-result-marker",
      };
      store.settleChild(created.batch.batchId, child!.childId, {
        state: "succeeded",
        resultDigest: sha256Json(resultPayload),
        resultPayload,
      });
      expect(store.readResult(created.batch.batchId, child!.childId)).toEqual(resultPayload);
      store.close();

      expect(readFileSync(path).includes(Buffer.from("private-retained-result-marker"))).toBe(false);
      const database = new DatabaseSync(path);
      const row = database.prepare(`
        SELECT result_tag FROM gateway_batch_children WHERE batch_id=? AND child_id=?
      `).get(created.batch.batchId, child!.childId) as { result_tag: string };
      const replacementTag = `${row.result_tag.startsWith("A") ? "B" : "A"}${row.result_tag.slice(1)}`;
      database.prepare(`
        UPDATE gateway_batch_children SET result_tag=? WHERE batch_id=? AND child_id=?
      `).run(replacementTag, created.batch.batchId, child!.childId);
      database.close();

      const reopened = new DurableBatchStore({ path, encryptionKey: key });
      expect(() => reopened.readResult(created.batch.batchId, child!.childId)).toThrow();
      reopened.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("BAT-02 and BAT-09 retain all child facts and reduce a 100-course mixed result to partial", async () => {
    const store = new DurableBatchStore({ path: ":memory:", encryptionKey: randomBytes(32) });
    const created = readBatch(store, 100);
    const result = await runBatchWindow(store, created.batch.batchId, async ({ child }) => ({
      state: child.ordinal === 50 ? "failed" : "succeeded",
      resultDigest: sha256Json({ childId: child.childId }),
    }), {
      expectedCatalogDigest: catalogDigest,
      expectedCourseSetDigest: created.manifest.courseSet.digest,
      expectedProfileDigest: profileDigest,
      maxChildren: 100,
    });
    expect(result.batch).toMatchObject({ state: "partial", succeededChildren: 99, failedChildren: 1 });
    expect(store.listChildren(created.batch.batchId, 0, 100).children).toHaveLength(100);
    store.close();
  });

  it("BAT-05 and BAT-06 stop pending children while preserving running child truth", () => {
    const store = new DurableBatchStore({ path: ":memory:", encryptionKey: randomBytes(32) });
    const created = readBatch(store, 3);
    store.beginRun(created.batch.batchId, catalogDigest, {
      courseSetDigest: created.manifest.courseSet.digest,
      profileDigest,
    });
    const [running] = store.claimPending(created.batch.batchId, 1);
    expect(running?.state).toBe("running");
    expect(store.pause(created.batch.batchId).state).toBe("paused");
    expect(store.claimPending(created.batch.batchId, 2)).toEqual([]);
    store.beginRun(created.batch.batchId, catalogDigest, {
      courseSetDigest: created.manifest.courseSet.digest,
      profileDigest,
    });
    expect(store.cancel(created.batch.batchId).state).toBe("inspection_required");
    expect(store.get(created.batch.batchId).children.filter((child) => child.state === "cancelled")).toHaveLength(2);
    const settled = store.settleChild(created.batch.batchId, running!.childId, {
      state: "succeeded",
      resultDigest: sha256Json({ childId: running!.childId }),
    });
    expect(settled.state).toBe("succeeded");
    store.close();
  });

  it("finds a ready child beyond a blocked dependency prefix", async () => {
    const store = new DurableBatchStore({ path: ":memory:", encryptionKey: randomBytes(32) });
    const prerequisiteId = "course:501";
    const children = Array.from({ length: 501 }, (_, index) => ({
      ...readChild(index + 1),
      dependencyChildIds: index < 500 ? [prerequisiteId] : [],
    }));
    const created = store.create({
      name: "Forward dependency",
      mode: "read_only",
      catalogDigest,
      concurrency: 1,
      operationFamily: "course_read",
      profileDigest,
      expiresAt: "2030-01-01T00:00:00.000Z",
      children,
    });
    const started: string[] = [];
    const firstWindow = await runBatchWindow(store, created.batch.batchId, async ({ child }) => {
      started.push(child.childId);
      return { state: "succeeded", resultDigest: sha256Json({ childId: child.childId }) };
    }, {
      expectedCatalogDigest: catalogDigest,
      expectedCourseSetDigest: created.manifest.courseSet.digest,
      expectedProfileDigest: profileDigest,
      maxChildren: 2,
    });
    expect(started).toEqual([prerequisiteId, "course:1"]);
    expect(firstWindow.batch).toMatchObject({ state: "running", succeededChildren: 2, pendingChildren: 499 });
    store.close();
  });

  it("settles a dependent for inspection when its dependency does not succeed", async () => {
    const store = new DurableBatchStore({ path: ":memory:", encryptionKey: randomBytes(32) });
    const created = store.create({
      name: "Failed dependency",
      mode: "read_only",
      catalogDigest,
      concurrency: 1,
      operationFamily: "course_read",
      profileDigest,
      expiresAt: "2030-01-01T00:00:00.000Z",
      children: [
        readChild(1),
        { ...readChild(2), dependencyChildIds: ["course:1"] },
        { ...readChild(3), dependencyChildIds: ["course:2"] },
      ],
    });
    const options = {
      expectedCatalogDigest: catalogDigest,
      expectedCourseSetDigest: created.manifest.courseSet.digest,
      expectedProfileDigest: profileDigest,
      maxChildren: 10,
    };
    const first = await runBatchWindow(store, created.batch.batchId, async ({ child }) => ({
      state: "failed",
      resultDigest: sha256Json({ childId: child.childId }),
    }), options);
    expect(first).toMatchObject({ processed: 1 });
    expect(first.batch).toMatchObject({
      state: "inspection_required",
      pendingChildren: 0,
      failedChildren: 1,
      unknownChildren: 2,
    });
    expect(store.get(created.batch.batchId).children.slice(1).map((child) => ({
      childId: child.childId,
      state: child.state,
      gatewayOperationState: child.gatewayOperationState,
    }))).toEqual([
      { childId: "course:2", state: "unknown", gatewayOperationState: "dependency_unverified" },
      { childId: "course:3", state: "unknown", gatewayOperationState: "dependency_unverified" },
    ]);
    expect(store.hasActiveBatches()).toBe(false);
    store.close();
  });

  it("BAT-07 and BAT-08 block incomplete discovery and target-set drift", () => {
    expect(() => resolveBatchCourseSet({
      source: "account_search",
      courseIds: ["1"],
      complete: false,
      allCoursesRequested: true,
      paginationComplete: false,
    })).toThrow(/incomplete course discovery/);

    const store = new DurableBatchStore({ path: ":memory:", encryptionKey: randomBytes(32) });
    const created = readBatch(store, 1);
    expect(() => store.beginRun(created.batch.batchId, catalogDigest, {
      courseSetDigest: "c".repeat(64),
      profileDigest,
    })).toThrow(/target or profile facts are stale/);
    expect(store.getBatch(created.batch.batchId).state).toBe("paused");
    store.close();
  });

  it("uses response-aware bounded concurrency and jittered Retry-After backoff", async () => {
    const store = new DurableBatchStore({ path: ":memory:", encryptionKey: randomBytes(32) });
    const created = readBatch(store, 4);
    let slept = 0;
    const result = await runBatchWindow(store, created.batch.batchId, async ({ child }) => ({
      state: "succeeded",
      resultDigest: sha256Json({ childId: child.childId }),
    }), {
      expectedCatalogDigest: catalogDigest,
      expectedCourseSetDigest: created.manifest.courseSet.digest,
      expectedProfileDigest: profileDigest,
      maxChildren: 4,
      ratePolicy: { requestCost: 2, rateLimitRemaining: 4, retryAfterMs: 100, jitterRatio: 0.2 },
      random: () => 0.5,
      sleep: async (milliseconds) => { slept = milliseconds; },
    });
    expect(result).toMatchObject({ effectiveConcurrency: 2, backoffMs: 110, processed: 4 });
    expect(slept).toBe(110);
    store.close();
  });

  it("reduces later waves from trusted response telemetry", async () => {
    const store = new DurableBatchStore({ path: ":memory:", encryptionKey: randomBytes(32) });
    const created = store.create({
      name: "Adaptive read",
      mode: "read_only",
      catalogDigest,
      concurrency: 2,
      operationFamily: "course_read",
      profileDigest,
      expiresAt: "2030-01-01T00:00:00.000Z",
      courseSet: { source: "explicit", courseIds: ["1", "2", "3", "4"], complete: true },
      children: [1, 2, 3, 4].map(readChild),
    });
    const started: string[] = [];
    const slept: number[] = [];
    const result = await runBatchWindow(store, created.batch.batchId, async ({ child }) => {
      started.push(child.childId);
      return {
        state: "succeeded",
        resultDigest: sha256Json({ childId: child.childId }),
        ...(child.ordinal < 2 ? {
          ratePolicy: { requestCost: 1.5, rateLimitRemaining: 1.5, retryAfterMs: 100 },
        } : {}),
      };
    }, {
      expectedCatalogDigest: catalogDigest,
      expectedCourseSetDigest: created.manifest.courseSet.digest,
      expectedProfileDigest: profileDigest,
      maxChildren: 4,
      random: () => 0,
      sleep: async (milliseconds) => { slept.push(milliseconds); },
    });
    expect(started).toEqual(["course:1", "course:2", "course:3", "course:4"]);
    expect(result).toMatchObject({ effectiveConcurrency: 1, backoffMs: 100, processed: 4 });
    expect(slept).toEqual([100]);
    store.close();
  });

  it("keeps response rate telemetry across a bounded window and process restart", async () => {
    const directory = mkdtempSync(join(tmpdir(), "morrow-batch-rate-state-"));
    const path = join(directory, "morrow.sqlite3");
    const key = randomBytes(32);
    let now = Date.parse("2029-01-01T00:00:00.000Z");
    const clock = () => new Date(now);
    try {
      const firstStore = new DurableBatchStore({ path, encryptionKey: key, now: clock });
      const created = readBatch(firstStore, 2);
      const first = await runBatchWindow(firstStore, created.batch.batchId, async ({ child }) => ({
        state: "succeeded",
        resultDigest: sha256Json({ childId: child.childId }),
        ratePolicy: { requestCost: 2, rateLimitRemaining: 2, retryAfterMs: 300 },
      }), {
        expectedCatalogDigest: catalogDigest,
        expectedCourseSetDigest: created.manifest.courseSet.digest,
        expectedProfileDigest: profileDigest,
        maxChildren: 1,
        random: () => 0,
      });
      expect(first).toMatchObject({ processed: 1, remaining: 1, backoffMs: 0 });
      expect(firstStore.readRateStates(created.batch.batchId)).toMatchObject([{
        sourceId: "example-platform",
        policy: { requestCost: 2, rateLimitRemaining: 2 },
        remainingDelayMs: 300,
      }]);
      firstStore.close();

      const secondStore = new DurableBatchStore({ path, encryptionKey: key, now: clock });
      const slept: number[] = [];
      const started: string[] = [];
      const second = await runBatchWindow(secondStore, created.batch.batchId, async ({ child }) => {
        started.push(child.childId);
        return { state: "succeeded", resultDigest: sha256Json({ childId: child.childId }) };
      }, {
        expectedCatalogDigest: catalogDigest,
        expectedCourseSetDigest: created.manifest.courseSet.digest,
        expectedProfileDigest: profileDigest,
        maxChildren: 1,
        random: () => 0,
        sleep: async (milliseconds) => { slept.push(milliseconds); now += milliseconds; },
      });
      expect(slept).toEqual([300]);
      expect(started).toEqual(["course:2"]);
      expect(second).toMatchObject({ processed: 1, remaining: 0, backoffMs: 300, effectiveConcurrency: 1 });
      expect(secondStore.readRateStates(created.batch.batchId)[0]).toMatchObject({ remainingDelayMs: 0, notBeforeAt: null });
      secondStore.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects a corrupt durable rate deadline before it can create an unbounded wait", () => {
    const directory = mkdtempSync(join(tmpdir(), "morrow-batch-rate-corrupt-"));
    const path = join(directory, "morrow.sqlite3");
    const key = randomBytes(32);
    const now = Date.parse("2029-01-01T00:00:00.000Z");
    try {
      const store = new DurableBatchStore({ path, encryptionKey: key, now: () => new Date(now) });
      const created = readBatch(store, 1);
      store.recordRateState(created.batch.batchId, "example-platform", { requestCost: 1 }, 300);
      store.close();

      const database = new DatabaseSync(path);
      database.prepare(`
        UPDATE gateway_batch_rate_state SET not_before_at=? WHERE batch_id=? AND source_id=?
      `).run("2029-01-02T00:00:00.000Z", created.batch.batchId, "example-platform");
      database.close();

      const reopened = new DurableBatchStore({ path, encryptionKey: key, now: () => new Date(now) });
      expect(() => reopened.readRateStates(created.batch.batchId)).toThrow(/deadline is invalid/);
      reopened.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("resumes an exhausted response budget after its saved cooldown and restores approved concurrency", async () => {
    const directory = mkdtempSync(join(tmpdir(), "morrow-batch-rate-replenish-"));
    const path = join(directory, "morrow.sqlite3");
    const key = randomBytes(32);
    let now = Date.parse("2029-01-01T00:00:00.000Z");
    let store = new DurableBatchStore({ path, encryptionKey: key, now: () => new Date(now) });
    try {
      const created = readBatch(store, 5);
      const dispatched: string[] = [];
      const first = await runBatchWindow(store, created.batch.batchId, async ({ child }) => {
        dispatched.push(child.childId);
        return {
          state: "succeeded",
          resultDigest: sha256Json({ childId: child.childId }),
          ratePolicy: { requestCost: 1, rateLimitRemaining: 0, retryAfterMs: 2_000 },
        };
      }, {
        expectedCatalogDigest: catalogDigest,
        maxChildren: 1,
        ratePolicy: { requestCost: 1, rateLimitRemaining: 2 },
        random: () => 0,
      });
      expect(first).toMatchObject({ processed: 1, remaining: 4 });
      store.close();

      now += 500;
      store = new DurableBatchStore({ path, encryptionKey: key, now: () => new Date(now) });
      const slept: number[] = [];
      let active = 0;
      let maximumActive = 0;
      const resumed = await runBatchWindow(store, created.batch.batchId, async ({ child }) => {
        dispatched.push(child.childId);
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await Promise.resolve();
        active -= 1;
        return {
          state: "succeeded",
          resultDigest: sha256Json({ childId: child.childId }),
          ratePolicy: { requestCost: 1, rateLimitRemaining: 100 },
        };
      }, {
        expectedCatalogDigest: catalogDigest,
        maxChildren: 4,
        ratePolicy: { requestCost: 1, rateLimitRemaining: 2 },
        random: () => 0,
        sleep: async (milliseconds) => { slept.push(milliseconds); now += milliseconds; },
      });
      expect(slept).toEqual([1_500]);
      expect(maximumActive).toBe(2);
      expect(dispatched).toEqual(["course:1", "course:2", "course:3", "course:4", "course:5"]);
      expect(resumed).toMatchObject({ processed: 4, remaining: 0, batch: { state: "completed" } });
    } finally {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("retains another source's lower budget after a later source reports replenishment", async () => {
    const store = new DurableBatchStore({ path: ":memory:", encryptionKey: randomBytes(32) });
    try {
      const created = store.create({
        name: "Separate source budgets",
        mode: "read_only",
        catalogDigest,
        concurrency: 4,
        children: [1, 2, 3, 4, 5].map((index) => ({
          ...readChild(index), sourceId: index === 1 || index === 4 ? "source-a" : "source-b",
        })),
      });
      store.recordRateState(created.batch.batchId, "source-a", { requestCost: 1, rateLimitRemaining: 1 }, 0);
      store.recordRateState(created.batch.batchId, "source-b", { requestCost: 1, rateLimitRemaining: 100 }, 0);
      let active = 0;
      let maximumActive = 0;
      const dispatched: string[] = [];
      const result = await runBatchWindow(store, created.batch.batchId, async ({ child }) => {
        dispatched.push(child.childId);
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await Promise.resolve();
        active -= 1;
        return {
          state: "succeeded",
          resultDigest: sha256Json({ childId: child.childId }),
          ratePolicy: { requestCost: 1, rateLimitRemaining: child.sourceId === "source-a" ? 1 : 100 },
        };
      }, { expectedCatalogDigest: catalogDigest, maxChildren: 5 });
      expect(maximumActive).toBe(1);
      expect(dispatched).toEqual(["course:1", "course:2", "course:3", "course:4", "course:5"]);
      expect(result).toMatchObject({ processed: 5, remaining: 0, batch: { state: "completed" } });
      expect(store.readRateStates(created.batch.batchId)).toMatchObject([
        { sourceId: "source-a", policy: { requestCost: 1, rateLimitRemaining: 1 } },
        { sourceId: "source-b", policy: { requestCost: 1, rateLimitRemaining: 100 } },
      ]);
    } finally { store.close(); }
  });

  it("does not probe when the frozen manifest explicitly permits no rate budget", async () => {
    const store = new DurableBatchStore({ path: ":memory:", encryptionKey: randomBytes(32) });
    try {
      const created = store.create({
        name: "Frozen zero budget",
        mode: "read_only",
        catalogDigest,
        concurrency: 4,
        ratePolicy: { requestCost: 1, rateLimitRemaining: 0 },
        children: [readChild(1)],
      });
      store.recordRateState(created.batch.batchId, "example-platform", { requestCost: 1, rateLimitRemaining: 100 }, 0);
      const dispatched: string[] = [];
      const result = await runBatchWindow(store, created.batch.batchId, async ({ child }) => {
        dispatched.push(child.childId);
        return { state: "succeeded", resultDigest: sha256Json({ childId: child.childId }) };
      }, { expectedCatalogDigest: catalogDigest });
      expect(dispatched).toEqual([]);
      expect(result).toMatchObject({ processed: 0, remaining: 1, effectiveConcurrency: 0, backoffMs: 0 });
    } finally { store.close(); }
  });

  it("refreshes an insufficient response budget with a paced unsent child while retaining frozen concurrency", async () => {
    const store = new DurableBatchStore({ path: ":memory:", encryptionKey: randomBytes(32) });
    try {
      const created = readBatch(store, 3);
      const dispatched: string[] = [];
      const slept: number[] = [];
      const result = await runBatchWindow(store, created.batch.batchId, async ({ child }) => {
        dispatched.push(child.childId);
        return {
          state: "succeeded",
          resultDigest: sha256Json({ childId: child.childId }),
          ratePolicy: { requestCost: 1, rateLimitRemaining: child.ordinal === 1 ? 0.5 : 100 },
        };
      }, {
        expectedCatalogDigest: catalogDigest,
        maxChildren: 3,
        ratePolicy: { requestCost: 1, rateLimitRemaining: 1 },
        random: () => 0,
        sleep: async (milliseconds) => { slept.push(milliseconds); },
      });
      expect(slept).toEqual([1_000]);
      expect(dispatched).toEqual(["course:1", "course:2", "course:3"]);
      expect(result).toMatchObject({ processed: 3, remaining: 0, effectiveConcurrency: 1 });
    } finally { store.close(); }
  });

  it("pauses an automatic write window before a rate-reduced next wave after an unverified result", async () => {
    const store = new DurableBatchStore({ path: ":memory:", encryptionKey: randomBytes(32) });
    const created = store.create({
      name: "Guarded writes",
      mode: "stage_writes",
      catalogDigest,
      concurrency: 2,
      operationFamily: "page_edit",
      profileDigest,
      expiresAt: "2030-01-01T00:00:00.000Z",
      courseSet: { source: "explicit", courseIds: ["1", "2", "3"], complete: true },
      children: [1, 2, 3].map((index) => ({
        ...readChild(index), readOnly: false, publicToolName: "canvas_page_edit", sourceToolName: "canvas_page_edit",
      })),
    });
    const dispatched: string[] = [];
    const result = await runBatchWindow(store, created.batch.batchId, async ({ child }) => {
      dispatched.push(child.childId);
      return {
        state: "unknown",
        resultDigest: sha256Json({ childId: child.childId }),
        gatewayOperationState: "awaiting_verification",
      };
    }, {
      expectedCatalogDigest: catalogDigest,
      expectedCourseSetDigest: created.manifest.courseSet.digest,
      expectedProfileDigest: profileDigest,
      maxChildren: 3,
      ratePolicy: { requestCost: 10, rateLimitRemaining: 10 },
      stopOnUnverified: true,
    });
    expect(dispatched).toEqual(["course:1"]);
    expect(result.batch).toMatchObject({ state: "paused", pendingChildren: 2, unknownChildren: 1 });
    store.close();
  });

  it("does not claim a child when no rate budget remains", async () => {
    const waiting = new DurableBatchStore({ path: ":memory:", encryptionKey: randomBytes(32) });
    const waitingBatch = readBatch(waiting, 2);
    const waited: number[] = [];
    const waitingDispatched: string[] = [];
    const waitedResult = await runBatchWindow(waiting, waitingBatch.batch.batchId, async ({ child }) => {
      waitingDispatched.push(child.childId);
      return { state: "succeeded", resultDigest: sha256Json({ childId: child.childId }) };
    }, {
      expectedCatalogDigest: catalogDigest,
      expectedCourseSetDigest: waitingBatch.manifest.courseSet.digest,
      expectedProfileDigest: profileDigest,
      maxChildren: 2,
      ratePolicy: { requestCost: 1, rateLimitRemaining: 0, retryAfterMs: 250 },
      random: () => 0,
      sleep: async (milliseconds) => { waited.push(milliseconds); },
    });
    expect(waitingDispatched).toEqual([]);
    expect(waited).toEqual([250]);
    expect(waitedResult).toMatchObject({ processed: 0, effectiveConcurrency: 0, backoffMs: 250 });
    expect(waitedResult.batch.pendingChildren).toBe(2);
    waiting.close();

    const blocked = new DurableBatchStore({ path: ":memory:", encryptionKey: randomBytes(32) });
    const blockedBatch = readBatch(blocked, 2);
    const blockedDispatched: string[] = [];
    let slept = false;
    const blockedResult = await runBatchWindow(blocked, blockedBatch.batch.batchId, async ({ child }) => {
      blockedDispatched.push(child.childId);
      return { state: "succeeded", resultDigest: sha256Json({ childId: child.childId }) };
    }, {
      expectedCatalogDigest: catalogDigest,
      expectedCourseSetDigest: blockedBatch.manifest.courseSet.digest,
      expectedProfileDigest: profileDigest,
      maxChildren: 2,
      ratePolicy: { requestCost: 1, rateLimitRemaining: 0 },
      random: () => 0,
      sleep: async () => { slept = true; },
    });
    expect(blockedDispatched).toEqual([]);
    expect(slept).toBe(false);
    expect(blockedResult).toMatchObject({ processed: 0, effectiveConcurrency: 0, backoffMs: 0 });
    expect(blockedResult.batch.pendingChildren).toBe(2);
    blocked.close();
  });

  it("stops an automatic window during retry backoff without dispatching claimed work", async () => {
    const store = new DurableBatchStore({ path: ":memory:", encryptionKey: randomBytes(32) });
    const created = readBatch(store, 2);
    const controller = new AbortController();
    const dispatched: string[] = [];
    const result = await runBatchWindow(store, created.batch.batchId, async ({ child }) => {
      dispatched.push(child.childId);
      return { state: "succeeded", resultDigest: sha256Json({ childId: child.childId }) };
    }, {
      expectedCatalogDigest: catalogDigest,
      expectedCourseSetDigest: created.manifest.courseSet.digest,
      expectedProfileDigest: profileDigest,
      maxChildren: 2,
      ratePolicy: { retryAfterMs: 300_000 },
      signal: controller.signal,
      sleep: async () => { controller.abort(); },
    });
    expect(dispatched).toEqual([]);
    expect(result.batch).toMatchObject({ state: "paused", pendingChildren: 2, runningChildren: 0 });
    store.close();
  });
});

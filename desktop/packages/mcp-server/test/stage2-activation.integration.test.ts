import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isJsonObject, sha256Text, type JsonObject } from "@morrow/contracts";
import { stableText } from "@morrow/canvas-api-catalog";
import { planGradingChange } from "../src/grading-consistency.js";
import {
  COURSE_ID,
  SOURCE_BINDING_ID,
  createStage2Harness,
  type Stage2Harness,
} from "./fixtures/stage2-harness.js";

const CASE_TIMEOUT_MS = 30_000;
const OLD_URL = "https://school.example.test/cdc/old-unit";
const NEW_URL = "https://school.example.test/cdc/new-unit";
const BEFORE_TABLE = "<table><tr><td>Existing</td></tr></table>";

function pageBodyDigest(body: string): string {
  return createHash("sha256").update(stableText(body)).digest("hex");
}

function operationId(result: JsonObject): string {
  const value = isJsonObject(result.structuredContent) ? result.structuredContent.operationId : undefined;
  if (typeof value !== "string") throw new Error("operation id missing");
  return value;
}

function guardedPageRequest(harness: Stage2Harness, findText: string) {
  const page = harness.state.page;
  return {
    course_id: COURSE_ID,
    url_or_id: page.url,
    _morrow: {
      source_binding_id: SOURCE_BINDING_ID,
      canvas_content_guard: {
        kind: "page_text",
        course_id: COURSE_ID,
        page_id: page.pageId,
        revision_id: "901",
        body_sha256: sha256Text(stableText(page.body)),
        fields: {
          url: page.url,
          title: page.title,
          published: page.published,
          front_page: false,
          editing_roles: "teachers",
          publish_at: null,
        },
        find_text: findText,
        replace_text: NEW_URL,
      },
    },
  };
}

describe("Stage 2 activation: guarded patch sibling hint", () => {
  let harness: Stage2Harness;
  beforeAll(async () => {
    harness = await createStage2Harness();
  }, CASE_TIMEOUT_MS);
  afterAll(async () => {
    await harness?.close();
  });

  it("attaches a sibling hint to a verified guarded text patch", async () => {
    harness.state.page = { url: "guarded-page", title: "Guarded", body: `<p>${OLD_URL}</p>`, published: true, pageId: "900" };
    harness.state.otherPages = [{ url: "copy-page", title: "Copy", body: `<p><a href="${OLD_URL}">old</a></p>` }];
    harness.state.copyScanFails = false;
    const planned = await harness.runtime.call("canvas_update_create_page_courses", guardedPageRequest(harness, OLD_URL));
    const id = operationId(planned);
    harness.runtime.approveOperation(id);
    const dispatched = await harness.runtime.dispatchOperation(id);
    const structured = dispatched.structuredContent as JsonObject;
    expect(structured).toMatchObject({ verification: { status: "verified" }, siblings: { searched: true, count: 1 } });
  }, CASE_TIMEOUT_MS);

  it("never fails the write when the sibling scan fails", async () => {
    harness.state.page = { url: "guarded-page", title: "Guarded", body: `<p>${OLD_URL}</p>`, published: true, pageId: "900" };
    harness.state.copyScanFails = true;
    try {
      const planned = await harness.runtime.call("canvas_update_create_page_courses", guardedPageRequest(harness, OLD_URL));
      const id = operationId(planned);
      harness.runtime.approveOperation(id);
      const dispatched = await harness.runtime.dispatchOperation(id);
      const structured = dispatched.structuredContent as JsonObject;
      expect(structured).toMatchObject({ verification: { status: "verified" }, siblings: { searched: false, reason: "scan_failed" } });
    } finally {
      harness.state.copyScanFails = false;
    }
  }, CASE_TIMEOUT_MS);

  it("skips sibling scan on unconfirmed or mismatch guarded writes", async () => {
    for (const status of ["unconfirmed", "mismatch"] as const) {
      harness.state.page = {
        url: `guarded-page-${status}`,
        title: "Guarded",
        body: `<p>${OLD_URL}</p>`,
        published: true,
        pageId: status === "unconfirmed" ? "901" : "902",
      };
      harness.state.otherPages = [{ url: "copy-page", title: "Copy", body: `<p><a href="${OLD_URL}">old</a></p>` }];
      harness.state.writeVerificationStatus = status;
      try {
        const planned = await harness.runtime.call("canvas_update_create_page_courses", guardedPageRequest(harness, OLD_URL));
        const id = operationId(planned);
        harness.runtime.approveOperation(id);
        const readsBeforeDispatch = harness.state.reads.length;
        const dispatched = await harness.runtime.dispatchOperation(id);
        const dispatchReads = harness.state.reads.slice(readsBeforeDispatch);
        expect(dispatchReads.some((entry) => entry.toolName === "canvas_get_single_course_courses" || entry.toolName === "canvas_list_pages_courses")).toBe(false);
        const structured = dispatched.structuredContent as JsonObject;
        expect(structured.verification).toMatchObject({ status });
        expect(Object.hasOwn(structured, "siblings")).toBe(false);
      } finally {
        harness.state.writeVerificationStatus = "verified";
      }
    }
  }, CASE_TIMEOUT_MS);

  it("marks an incomplete zero-match sibling scan as not searched instead of count 0", async () => {
    harness.state.page = {
      url: "guarded-page-incomplete",
      title: "Guarded",
      body: `<p>${OLD_URL}</p>`,
      published: true,
      pageId: "903",
    };
    harness.state.otherPages = [];
    harness.state.copyPagesReadFails = true;
    try {
      const planned = await harness.runtime.call("canvas_update_create_page_courses", guardedPageRequest(harness, OLD_URL));
      const id = operationId(planned);
      harness.runtime.approveOperation(id);
      const dispatched = await harness.runtime.dispatchOperation(id);
      const structured = dispatched.structuredContent as JsonObject;
      expect(structured).toMatchObject({
        verification: { status: "verified" },
        siblings: { searched: false, reason: "unread_collections", complete: false },
      });
    } finally {
      harness.state.copyPagesReadFails = false;
    }
  }, CASE_TIMEOUT_MS);
});

describe("Stage 2 activation: grading readback", () => {
  let harness: Stage2Harness;
  beforeAll(async () => {
    harness = await createStage2Harness();
  }, CASE_TIMEOUT_MS);
  afterAll(async () => {
    await harness?.close();
  });

  it("plans a grading batch whose child carries the grading baseline under the plan digest", async () => {
    harness.state.assignmentRead = {
      id: "301",
      name: "Lab",
      description: "<p>Live assignment.</p>",
      published: true,
      points_possible: 40,
      grading_type: "points",
      use_rubric_for_grading: false,
    };
    const plan = await planGradingChange(harness.morrow, {
      kind: "assignment_change",
      source_binding_id: SOURCE_BINDING_ID,
      course_id: COURSE_ID,
      assignment_id: "301",
      points_possible: 50,
    });
    const batch = plan.batch as { batchId: string };
    const frozen = harness.morrow.batches.readArguments(batch.batchId, "grading:assignment:301") as JsonObject;
    expect((frozen._morrow as JsonObject).grading_baseline).toMatchObject({ points_possible: 40, grading_type: "points" });
  }, CASE_TIMEOUT_MS);

  it("strips the grading baseline on the wire and reports a diverged grading readback", async () => {
    const baseline = {
      points_possible: 40,
      grading_type: "points",
      use_rubric_for_grading: false,
      rubric_total: null,
      hide_points: null,
      hide_score_total: null,
    };
    harness.state.assignmentRead = {
      id: "301",
      name: "Lab",
      description: "<p>Live assignment.</p>",
      published: true,
      points_possible: 40,
      grading_type: "points",
      use_rubric_for_grading: false,
    };
    const planned = await harness.runtime.call("canvas_edit_assignment", {
      course_id: COURSE_ID,
      id: "301",
      assignment_points_possible: 50,
      _morrow: { source_binding_id: SOURCE_BINDING_ID, grading_baseline: baseline },
    });
    const id = operationId(planned);
    harness.runtime.approveOperation(id);
    // The fresh read after the write shows a grading field the plan did not name.
    harness.state.assignmentRead = {
      id: "301",
      name: "Lab",
      description: "<p>Live assignment.</p>",
      published: true,
      points_possible: 50,
      grading_type: "percent",
      use_rubric_for_grading: false,
    };
    const dispatched = await harness.runtime.dispatchOperation(id);
    const written = harness.state.writes.at(-1);
    expect(written).toBeDefined();
    expect(JSON.stringify(written?.arguments)).not.toContain("grading_baseline");
    const structured = dispatched.structuredContent as JsonObject;
    expect(structured).toMatchObject({
      verification: { status: "mismatch" },
      data: { effect: "diverged", reason: "unplanned_change:grading_type" },
    });
  }, CASE_TIMEOUT_MS);

  it("reads the associated assignment id on association-only rubric attach and verifies planned grading flags", async () => {
    harness.state.assignmentRead = {
      id: "301",
      name: "Lab",
      description: "<p>Live assignment.</p>",
      published: true,
      points_possible: 40,
      grading_type: "points",
      use_rubric_for_grading: false,
      rubric: [{ id: "c1", points: 40 }],
      rubric_settings: { id: "55", points_possible: 40, hide_score_total: false },
    };
    harness.state.rubricRead = {
      id: "55",
      points_possible: 40,
      associations: [{ id: "777", association_id: "301", association_type: "Assignment", rubric_id: "55" }],
    };
    const plan = await planGradingChange(harness.morrow, {
      kind: "attach_grading_rubric",
      source_binding_id: SOURCE_BINDING_ID,
      course_id: COURSE_ID,
      assignment_id: "301",
      rubric_total: 40,
      use_for_grading: true,
      hide_score_total: true,
    });
    const batch = plan.batch as { batchId: string };
    const frozen = harness.morrow.batches.readArguments(batch.batchId, "grading:rubric:777") as JsonObject;
    expect((frozen._morrow as JsonObject).grading_baseline).toMatchObject({
      use_rubric_for_grading: false,
      hide_score_total: false,
    });

    const childOp = harness.morrow.batches.listChildren(batch.batchId, 0, 10).children[0]!;
    const childId = childOp.gatewayOperationId!;
    harness.runtime.approveOperation(childId);
    harness.state.assignmentRead = {
      id: "301",
      name: "Lab",
      description: "<p>Live assignment.</p>",
      published: true,
      points_possible: 40,
      grading_type: "points",
      use_rubric_for_grading: true,
      rubric: [{ id: "c1", points: 40 }],
      rubric_settings: { id: "55", points_possible: 40, hide_score_total: true },
    };
    const readsBeforeDispatch = harness.state.reads.length;
    const dispatched = await harness.runtime.dispatchOperation(childId);
    const assignmentReads = harness.state.reads
      .slice(readsBeforeDispatch)
      .filter((entry) => entry.toolName === "canvas_get_single_assignment");
    expect(assignmentReads).toHaveLength(1);
    expect(assignmentReads[0]!.arguments).toMatchObject({ course_id: COURSE_ID, id: "301" });
    expect((dispatched.structuredContent as JsonObject)).toMatchObject({
      verification: { status: "verified" },
    });
  }, CASE_TIMEOUT_MS);

  it("reports diverged when association-only rubric attach triggers an unplanned assignment grading change", async () => {
    const baseline = {
      points_possible: 40,
      grading_type: "points",
      use_rubric_for_grading: false,
      rubric_total: 40,
      hide_points: null,
      hide_score_total: false,
    };
    const planned = await harness.runtime.call("canvas_update_rubricassociation", {
      course_id: COURSE_ID,
      id: "777",
      rubric_association_rubric_id: "55",
      rubric_association_association_id: "301",
      rubric_association_association_type: "Assignment",
      rubric_association_use_for_grading: true,
      rubric_association_hide_score_total: true,
      _morrow: { source_binding_id: SOURCE_BINDING_ID, grading_baseline: baseline },
    });
    const id = operationId(planned);
    harness.runtime.approveOperation(id);
    harness.state.assignmentRead = {
      id: "301",
      name: "Lab",
      description: "<p>Live assignment.</p>",
      published: true,
      points_possible: 99,
      grading_type: "points",
      use_rubric_for_grading: true,
      rubric: [{ id: "c1", points: 40 }],
      rubric_settings: { id: "55", points_possible: 40, hide_score_total: true },
    };
    const dispatched = await harness.runtime.dispatchOperation(id);
    const structured = dispatched.structuredContent as JsonObject;
    expect(structured).toMatchObject({
      verification: { status: "mismatch" },
      data: { effect: "diverged", reason: "unplanned_change:points_possible" },
    });
  }, CASE_TIMEOUT_MS);
});

describe("Stage 2 activation: batch and correction integrity paths", () => {
  let harness: Stage2Harness;
  beforeAll(async () => {
    harness = await createStage2Harness();
  }, CASE_TIMEOUT_MS);
  afterAll(async () => {
    await harness?.close();
  });

  it("refuses a stage_writes batch publishing a module whose prerequisite is unpublished", async () => {
    harness.state.modules = [
      { id: "10", name: "Module 1", published: false, items: [] },
      { id: "20", name: "Module 2", published: false, prerequisite_module_ids: ["10"], items: [] },
    ];
    await expect(harness.morrow.batchCreate({
      name: "Publish module 2",
      mode: "stage_writes",
      concurrency: 1,
      courseSet: {
        source: "explicit",
        courseIds: [COURSE_ID],
        complete: true,
        paginationComplete: true,
        snapshotDigest: sha256Text("module-prereq-batch"),
      },
      profileDigest: sha256Text("profile"),
      planDigest: sha256Text("plan"),
      operations: [{
        childId: "module-20",
        courseId: COURSE_ID,
        tool: "canvas_update_module",
        sourceBindingId: SOURCE_BINDING_ID,
        arguments: { course_id: COURSE_ID, id: "20", module_published: true },
      }],
    })).rejects.toThrow(/unpublished/iu);
  }, CASE_TIMEOUT_MS);

  it("preserves unchanged tables and attaches expected_body_sha256 on batch and correction plans", async () => {
    harness.state.assignmentRead = {
      id: "301",
      name: "Lab",
      description: `${BEFORE_TABLE}<p>Old note.</p>`,
      published: true,
      points_possible: 40,
      grading_type: "points",
      use_rubric_for_grading: false,
    };
    const expectedDigest = pageBodyDigest(`${BEFORE_TABLE}<p>Old note.</p>`);
    const created = await harness.morrow.batchCreate({
      name: "Update assignment body note",
      mode: "stage_writes",
      concurrency: 1,
      courseSet: {
        source: "explicit",
        courseIds: [COURSE_ID],
        complete: true,
        paginationComplete: true,
        snapshotDigest: sha256Text("table-preserve-batch"),
      },
      profileDigest: sha256Text("profile"),
      planDigest: sha256Text("plan"),
      operations: [{
        childId: "assign-301",
        courseId: COURSE_ID,
        tool: "canvas_edit_assignment",
        sourceBindingId: SOURCE_BINDING_ID,
        arguments: {
          course_id: COURSE_ID,
          id: "301",
          assignment_description: `${BEFORE_TABLE}<p>New note.</p>`,
        },
      }],
    });
    const batchId = (created.batch as { batchId: string }).batchId;
    const childOp = harness.morrow.batches.listChildren(batchId, 0, 10).children[0]!;
    const childId = childOp.gatewayOperationId!;
    const batchRecord = harness.runtime.operationGet(childId) as JsonObject;
    const batchArgs = (batchRecord.plan as JsonObject).arguments as JsonObject;
    expect(batchArgs.assignment_description).toBe(`${BEFORE_TABLE}<p>New note.</p>`);
    expect(String(batchArgs.assignment_description)).not.toContain("<caption");
    expect((batchArgs._morrow as JsonObject).expected_body_sha256).toBe(expectedDigest);

    harness.runtime.approveOperation(childId);
    await harness.runtime.dispatchOperation(childId);

    const corrected = await harness.runtime.correctOperation(
      childId,
      "canvas_edit_assignment",
      {
        course_id: COURSE_ID,
        id: "301",
        assignment_description: `${BEFORE_TABLE}<p>Corrected note.</p>`,
        _morrow: { source_binding_id: SOURCE_BINDING_ID },
      },
    );
    const correctionId = operationId(corrected);
    const correctionRecord = harness.runtime.operationGet(correctionId) as JsonObject;
    const correctionArgs = (correctionRecord.plan as JsonObject).arguments as JsonObject;
    expect(correctionArgs.assignment_description).toBe(`${BEFORE_TABLE}<p>Corrected note.</p>`);
    expect(String(correctionArgs.assignment_description)).not.toContain("<caption");
    expect((correctionArgs._morrow as JsonObject).expected_body_sha256).toBe(expectedDigest);
  }, CASE_TIMEOUT_MS);
});

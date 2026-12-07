import { describe, expect, it } from "vitest";
import {
  assignmentState,
  gradingReport,
  gradingVerification,
  number,
  planAssignmentChange,
  planGradingChange,
  planRubricGrading,
  planRubricUpdate,
  POINTS_GRADING_TYPES,
  rubricSum,
  rubricTotal,
  sameValue,
  shown,
} from "../src/grading-consistency.js";

const rubricSettings = (extra: Record<string, unknown> = {}) => ({
  id: 9,
  points_possible: 40,
  hide_points: false,
  hide_score_total: false,
  ...extra,
});

describe("grading numeric values", () => {
  it("treats a boolean and a missing value as not a number", () => {
    expect(number(true)).toBeNull();
    expect(number(false)).toBeNull();
    expect(number(null)).toBeNull();
    expect(number(undefined)).toBeNull();
    expect(number("")).toBeNull();
    expect(number(" ")).toBeNull();
    expect(number("not a number")).toBeNull();
    expect(number(Number.NaN)).toBeNull();
  });

  it("accepts a numeric string the way Float did", () => {
    expect(number("30")).toBe(30);
    expect(number("30.5")).toBe(30.5);
    expect(number(30)).toBe(30);
  });

  it("shows 30, not 30.0", () => {
    expect(shown(30.0)).toBe(30);
    expect(shown("30")).toBe(30);
    expect(shown(30.5)).toBe(30.5);
    expect(shown("not a number")).toBe("not a number");
  });

  it("compares an integer with the same float or numeric string", () => {
    expect(sameValue(40, 40.0)).toBe(true);
    expect(sameValue(40, "40")).toBe(true);
    expect(sameValue(40, 41)).toBe(false);
    expect(sameValue(true, true)).toBe(true);
    expect(sameValue(false, true)).toBe(false);
    expect(sameValue(null, undefined)).toBe(false);
  });
});

describe("rubric totals", () => {
  it("reads rubric settings first, then the assignment points, then the criteria sum", () => {
    expect(rubricTotal({ rubric_settings: { points_possible: "40" }, points_possible: 50 })).toBe(40);
    expect(rubricTotal({ points_possible: 50 })).toBe(50);
    expect(rubricTotal({ rubric: [{ points: 10 }, { points: "30" }] })).toBe(40);
    expect(rubricTotal({ rubric_settings: {}, rubric: [{ points: 5 }, { points: 5 }] })).toBe(10);
    expect(rubricTotal({ rubric_settings: {}, rubric: [{ points: 5 }, { points: "x" }] })).toBeNull();
  });

  it("sums criteria sent as a list or a keyed map", () => {
    expect(rubricSum([{ points: 10 }, { points: 30 }])).toBe(40);
    expect(rubricSum({ a: { points: 10 }, b: { points: 15 } })).toBe(25);
    expect(rubricSum([{ points: true }, { points: 10 }])).toBe(10);
    expect(rubricSum(null)).toBe(0);
  });

  it("reads the assignment grading state, including hide flags", () => {
    const state = assignmentState({
      points_possible: 50,
      grading_type: "pass_fail",
      use_rubric_for_grading: true,
      rubric_settings: rubricSettings({ hide_points: true, hide_score_total: false }),
    });
    expect(state.rubric).toBe(true);
    expect(state.rubric_id).toBe(9);
    expect(state.rubric_total).toBe(40);
    expect(state.hide_points).toBe(true);
    expect(state.hide_score_total).toBe(false);
  });
});

describe("planRubricGrading", () => {
  it("moves a pass/fail assignment to points at the rubric total", () => {
    const plan = planRubricGrading({
      points_possible: 50,
      grading_type: "pass_fail",
      use_rubric_for_grading: false,
      rubric_settings: rubricSettings(),
    }, 40, true);
    expect(plan.assignment).toEqual({ grading_type: "points", points_possible: 40 });
    expect(plan.changes.map((entry) => entry.field)).toContain("grading_type");
    expect(plan.changes.map((entry) => entry.field)).toContain("points_possible");
    expect(plan.decision).toContain("graded by points");
    expect(plan.decision).toContain("40");
  });

  it("names the actual grading type when a percent assignment already matches", () => {
    const plan = planRubricGrading({
      points_possible: 40,
      grading_type: "percent",
      use_rubric_for_grading: true,
      rubric_settings: rubricSettings(),
    }, 40, true);
    expect(plan.assignment).toEqual({});
    expect(plan.decision).toContain("already matches");
    expect(plan.decision).toContain("graded by percent");
    expect(plan.decision).not.toContain("graded by points");
  });

  it("leaves a display rubric's assignment alone", () => {
    const plan = planRubricGrading({
      points_possible: 50,
      grading_type: "pass_fail",
      use_rubric_for_grading: true,
      rubric_settings: rubricSettings(),
    }, 40, false);
    expect(plan.assignment).toEqual({});
    expect(plan.decision).toContain("display only");
    expect(plan.changes.some((entry) => entry.field === "use_rubric_for_grading")).toBe(true);
  });

  it("never plans a grading rubric on a non-points grading type", () => {
    for (const gradingType of ["pass_fail", "not_graded", "", null]) {
      const plan = planRubricGrading({
        points_possible: 50,
        grading_type: gradingType,
        use_rubric_for_grading: false,
        rubric_settings: rubricSettings(),
      }, 40, true);
      const finalType = plan.assignment.grading_type ?? gradingType;
      expect(POINTS_GRADING_TYPES.includes(String(finalType))).toBe(true);
    }
  });
});

describe("planAssignmentChange", () => {
  const assignment = {
    points_possible: 30,
    grading_type: "points",
    use_rubric_for_grading: true,
    rubric_settings: rubricSettings({ points_possible: 30 }),
  };
  const grading = { id: 9, association_id: "100", total: 30, use_for_grading: true };

  it("turns off a grading rubric when the assignment becomes pass/fail", () => {
    const plan = planAssignmentChange(assignment, { grading_type: "pass_fail" }, grading);
    expect(plan.association).toEqual({ rubric_id: 9, use_for_grading: false });
    expect(plan.association_id).toBe("100");
    expect(plan.decision).toContain("stops being used for grading");
  });

  it("leaves the rubric on when the assignment stays points-based", () => {
    const plan = planAssignmentChange(assignment, { grading_type: "percent" }, grading);
    expect(plan.association).toBeNull();
    expect(plan.changes).toEqual([]);
  });
});

describe("planRubricUpdate", () => {
  it("moves a graded pass/fail assignment to points at the new total", () => {
    const plan = planRubricUpdate({ association_id: "100" }, 40, [{
      id: "301", points_possible: 30, grading_type: "pass_fail", use_rubric_for_grading: true,
      rubric_settings: rubricSettings({ points_possible: 30 }),
    }]);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]?.assignment).toEqual({ grading_type: "points", points_possible: 40 });
  });

  it("honours skip_points and does not force a points change", () => {
    const plan = planRubricUpdate({ association_id: "100" }, 40, [{
      id: "301", points_possible: 30, grading_type: "pass_fail", use_rubric_for_grading: true,
      rubric_settings: rubricSettings({ points_possible: 30 }),
    }], true);
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]?.assignment).toEqual({ grading_type: "points" });
    expect(plan.changes.some((entry) => entry.field === "points_possible")).toBe(false);
  });
});

describe("gradingReport", () => {
  const before = {
    points_possible: 40,
    grading_type: "points",
    use_rubric_for_grading: true,
    rubric_settings: rubricSettings(),
  };

  it("reports a change the plan did not name", () => {
    const after = structuredClone(before);
    (after.rubric_settings as Record<string, unknown>).hide_score_total = true;
    const report = gradingReport([], before, after);
    expect(report.changed).toContain("hide_score_total");
    expect(report.unplanned_changes).toContain("hide_score_total");
    const verdict = gradingVerification(report);
    expect(verdict?.effect).toBe("diverged");
    expect(verdict?.reason).toContain("hide_score_total");
  });

  it("does not treat a missing hide flag as a change", () => {
    const earlier = { ...before, rubric_settings: rubricSettings({ hide_points: true }) };
    const later = { ...before, rubric_settings: { id: 9, points_possible: 40 } };
    const report = gradingReport([], earlier, later);
    expect(report.changed).not.toContain("hide_points");
    expect(report.unplanned_changes).not.toContain("hide_points");
    expect(gradingVerification(report)).toBeNull();
  });

  it("does not treat 30 and 30.0 or a numeric string as a change", () => {
    const report = gradingReport([], { points_possible: 30 }, { points_possible: "30" });
    expect(report.changed).not.toContain("points_possible");
    expect(gradingVerification(report)).toBeNull();
  });

  it("reports a planned value the fresh read did not reach", () => {
    const report = gradingReport([{ field: "points_possible", to: 40 }], before, { ...before, points_possible: 50 });
    expect(report.unmet_plan).toContain("points_possible");
    expect(gradingVerification(report)?.reason).toContain("unmet_plan");
  });

  it("reports an inconsistent grading setup", () => {
    const report = gradingReport([], before, { ...before, grading_type: "pass_fail" });
    expect(report.consistent).toBe(false);
    expect(report.contradictions.length).toBeGreaterThan(0);
    expect(gradingVerification(report)?.reason).toContain("grading_inconsistent");
  });

  it("stays quiet when every changed field was planned", () => {
    const after = structuredClone(before);
    (after.rubric_settings as Record<string, unknown>).hide_score_total = true;
    const report = gradingReport([{ field: "hide_score_total", to: true }], before, after);
    expect(report.unplanned_changes).toEqual([]);
    expect(gradingVerification(report)).toBeNull();
  });
});

describe("planGradingChange attach_grading_rubric guards", () => {
  const makeRuntime = (assignmentData: Record<string, unknown>, rubricData: Record<string, unknown>) => {
    let capturedBatch: Record<string, unknown> | null = null;
    const runtime = {
      gateway: {
        config: { profile: "test" },
        catalog: { digest: "a".repeat(64) },
        searchCatalog: ({ query }: { query: string }) => ({
          tools: [{
            publicName: query,
            upstreamName: query,
            upstreamId: "canvas:school:10",
            annotations: { readOnlyHint: query.startsWith("canvas_get_") },
          }],
        }),
        capabilityGet: () => ({ descriptor: { route: { backend: "canvas-connector" } } }),
        callSourceOwned: async (tool: string) => {
          const data = tool === "canvas_get_single_assignment" ? assignmentData : rubricData;
          return {
            structuredContent: {
              schema: "morrow.canvas-connector.result.v1",
              ok: true,
              commandKind: "invoke_read",
              result: { ok: true, sent: true, truncated: false, data },
            },
          };
        },
        resultPage: () => { throw new Error("unexpected"); },
      },
      batchCreate: async (input: Record<string, unknown>) => {
        capturedBatch = input;
        return { batch: { batchId: input.batchId }, manifest: {} };
      },
    };
    return { runtime: runtime as never, getBatch: () => capturedBatch };
  };

  it("plans no phantom hide-flag changes and prints no undefined when hide flags are omitted", async () => {
    const { runtime, getBatch } = makeRuntime(
      {
        id: "101",
        points_possible: 50,
        grading_type: "pass_fail",
        use_rubric_for_grading: false,
        rubric_settings: { id: 9, points_possible: 40, hide_score_total: true },
      },
      {
        id: 9,
        points_possible: 40,
        associations: [{ id: "77", association_type: "Assignment", association_id: "101" }],
      },
    );
    const result = await planGradingChange(runtime, {
      kind: "attach_grading_rubric",
      source_binding_id: "src:1",
      course_id: "10",
      assignment_id: "101",
      rubric_total: 40,
      use_for_grading: true,
    });
    expect(result.changes.some((entry) => entry.field === "hide_points" || entry.field === "hide_score_total")).toBe(false);
    expect(result.sentence).not.toContain("undefined");
    const ops = (getBatch()?.operations as Array<Record<string, unknown>>) ?? [];
    const assoc = ops.find((op) => op.tool === "canvas_update_rubricassociation")?.arguments as Record<string, unknown>;
    expect(assoc).not.toHaveProperty("rubric_association_hide_score_total");
  });

  it("refuses attach when the read rubric has no readable total or differs from input", async () => {
    const missingTotal = makeRuntime(
      {
        id: "101",
        points_possible: 50,
        grading_type: "points",
        use_rubric_for_grading: false,
        rubric_settings: { id: 9 },
      },
      {
        id: 9,
        associations: [{ id: "77", association_type: "Assignment", association_id: "101" }],
      },
    );
    await expect(planGradingChange(missingTotal.runtime, {
      kind: "attach_grading_rubric",
      source_binding_id: "src:1",
      course_id: "10",
      assignment_id: "101",
      rubric_total: 40,
      use_for_grading: true,
    })).rejects.toThrow(/point total/i);

    const mismatchedTotal = makeRuntime(
      {
        id: "101",
        points_possible: 50,
        grading_type: "points",
        use_rubric_for_grading: false,
        rubric_settings: { id: 9, points_possible: 40 },
      },
      {
        id: 9,
        points_possible: 25,
        associations: [{ id: "77", association_type: "Assignment", association_id: "101" }],
      },
    );
    await expect(planGradingChange(mismatchedTotal.runtime, {
      kind: "attach_grading_rubric",
      source_binding_id: "src:1",
      course_id: "10",
      assignment_id: "101",
      rubric_total: 40,
      use_for_grading: true,
    })).rejects.toThrow(/25/);
  });
});

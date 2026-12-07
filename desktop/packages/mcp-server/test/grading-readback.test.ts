import { describe, expect, it } from "vitest";
import { gradingReport, gradingVerification } from "../src/grading-consistency.js";

const base = {
  points_possible: 40,
  grading_type: "points",
  use_rubric_for_grading: true,
  rubric_settings: { id: 9, points_possible: 40, hide_points: true, hide_score_total: false },
};

describe("grading readback", () => {
  it("never reports a false divergence when a hide flag is omitted on one read", () => {
    const before = structuredClone(base);
    const after = { ...structuredClone(base), rubric_settings: { id: 9, points_possible: 40, hide_score_total: false } };
    const report = gradingReport([], before, after);
    expect(report.unplanned_changes).toEqual([]);
    expect(report.changed).toEqual([]);
    expect(gradingVerification(report)).toBeNull();
  });

  it("never reports a false divergence when a hide flag appears on the fresh read", () => {
    const before = { ...structuredClone(base), rubric_settings: { id: 9, points_possible: 40 } };
    const after = structuredClone(base);
    const report = gradingReport([], before, after);
    expect(report.unplanned_changes).toEqual([]);
    expect(gradingVerification(report)).toBeNull();
  });

  it("reports a real unplanned change with a reason that names only fields", () => {
    const after = structuredClone(base);
    (after.rubric_settings as Record<string, unknown>).hide_score_total = true;
    const verdict = gradingVerification(gradingReport([], base, after));
    expect(verdict).toEqual({ effect: "diverged", reason: "unplanned_change:hide_score_total" });
  });

  it("does not diverge when a changed field was planned and reached", () => {
    const after = { ...structuredClone(base), points_possible: 40 };
    const report = gradingReport([{ field: "points_possible", to: 40 }], { ...base, points_possible: 30 }, after);
    expect(report.unplanned_changes).toEqual([]);
    expect(gradingVerification(report)).toBeNull();
  });

  it("does not treat a missing grading type as a contradiction", () => {
    const missingType = { ...structuredClone(base) };
    delete (missingType as Record<string, unknown>).grading_type;
    const report = gradingReport([], missingType, missingType);
    expect(report.contradictions).toEqual([]);
    expect(gradingVerification(report)).toBeNull();
  });

  it("reports a removed rubric as an unplanned change instead of ignoring missing non-hide fields", () => {
    const after = {
      points_possible: 40,
      grading_type: "points",
      use_rubric_for_grading: false,
    };
    const report = gradingReport([], { ...base, use_rubric_for_grading: false }, after);
    expect(report.changed).toContain("rubric_total");
    expect(report.unplanned_changes).toContain("rubric_total");
    expect(gradingVerification(report)).toEqual({
      effect: "diverged",
      reason: "unplanned_change:rubric_total",
    });
  });

  it("treats a planned non-hide field missing on fresh read as unmet", () => {
    const after = {
      points_possible: 40,
      grading_type: "points",
      use_rubric_for_grading: true,
    };
    const report = gradingReport([{ field: "rubric_total", to: 40 }], base, after);
    expect(report.unmet_plan).toContain("rubric_total");
    expect(gradingVerification(report)?.reason).toContain("unmet_plan:rubric_total");
  });

  it("carries no person or learner detail in the reason", () => {
    const after = structuredClone(base);
    after.points_possible = 55;
    const verdict = gradingVerification(gradingReport([], base, after));
    expect(verdict?.reason).toBe("unplanned_change:points_possible");
    expect(verdict?.reason).not.toMatch(/student|learner|@/iu);
  });

  it("preserves flat baselineOf rubric_total and hide flags during readback comparison", () => {
    const baseline = {
      points_possible: 40,
      grading_type: "points",
      use_rubric_for_grading: false,
      rubric_total: 40,
      hide_points: null,
      hide_score_total: false,
    };
    const after = {
      points_possible: 40,
      grading_type: "points",
      use_rubric_for_grading: true,
      rubric_settings: { id: 9, points_possible: 40, hide_score_total: true },
    };
    const cleanReport = gradingReport([
      { field: "use_rubric_for_grading", to: true },
      { field: "hide_score_total", to: true },
    ], baseline, after);
    expect(cleanReport.unplanned_changes).toEqual([]);
    expect(gradingVerification(cleanReport)).toBeNull();

    const unplannedReport = gradingReport([
      { field: "use_rubric_for_grading", to: true },
    ], baseline, after);
    expect(gradingVerification(unplannedReport)).toEqual({
      effect: "diverged",
      reason: "unplanned_change:hide_score_total",
    });
  });
});

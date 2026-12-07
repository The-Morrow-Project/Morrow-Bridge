import { describe, expect, it } from "vitest";
import {
  evaluateBrowserReadback,
  readbackPreImage,
  supportsReadbackPreImage,
  type BrowserReadbackPlan,
} from "../src/readback-plan.js";

const plan: BrowserReadbackPlan = {
  schema: "morrow.browser-readback-plan.v1",
  strategy: "updated-resource",
  readOperation: {
    toolName: "canvas_show_page_courses",
    nickname: "show_page_courses",
    service: "canvas",
    method: "GET",
    path: "/api/v1/courses/{course_id}/pages/{url_or_id}",
    readOnly: true,
  },
  arguments: { course_id: "42", url_or_id: "lesson" },
  assertions: [{ inputName: "body", paths: [["body"]], expected: "<p>New words.</p>" }],
  targetId: "7",
};

const record = (body: string) => ({ ok: true, status: 200, data: { page_id: "7", id: "7", body } });

describe("honest write outcomes", () => {
  it("verified after a different pre-image is a change", () => {
    const verification = evaluateBrowserReadback(plan, record("<p>New words.</p>"), { body: ["<p>Old words.</p>"] });
    expect(verification.status).toBe("verified");
    expect(verification.effect).toBe("changed");
  });

  it("verified when the pre-image already equalled the request is already matched", () => {
    const verification = evaluateBrowserReadback(plan, record("<p>New words.</p>"), { body: ["<p>New words.</p>"] });
    expect(verification.status).toBe("verified");
    expect(verification.effect).toBe("already_matched");
  });

  it("mismatch when the readback still equals the pre-image is not applied", () => {
    const verification = evaluateBrowserReadback(plan, record("<p>Old words.</p>"), { body: ["<p>Old words.</p>"] });
    expect(verification.status).toBe("mismatch");
    expect(verification.effect).toBe("not_applied");
  });

  it("a rotated file token in an unchanged pre-image is still not applied", () => {
    const before = '<p>Old words.</p><img src="/courses/42/files/9/preview?verifier=aaa111">';
    const after = '<p>Old words.</p><img src="/courses/42/files/9/preview?verifier=bbb222">';
    const verification = evaluateBrowserReadback(plan, record(after), { body: [before] });
    expect(verification.status).toBe("mismatch");
    expect(verification.effect).toBe("not_applied");
  });

  it("mismatch when the readback equals neither the request nor the pre-image is diverged", () => {
    const verification = evaluateBrowserReadback(plan, record("<p>Someone else's words.</p>"), { body: ["<p>Old words.</p>"] });
    expect(verification.status).toBe("mismatch");
    expect(verification.effect).toBe("diverged");
  });

  it("keeps today's result when no pre-image was taken", () => {
    const verified = evaluateBrowserReadback(plan, record("<p>New words.</p>"));
    expect(verified.status).toBe("verified");
    expect(verified).not.toHaveProperty("effect");
    const mismatched = evaluateBrowserReadback(plan, record("<p>Old words.</p>"));
    expect(mismatched.status).toBe("mismatch");
    expect(mismatched).not.toHaveProperty("effect");
  });

  it("takes a pre-image only from one readable target with requested fields", () => {
    expect(supportsReadbackPreImage(plan)).toBe(true);
    expect(readbackPreImage(plan, record("<p>Old words.</p>"))).toEqual({ body: ["<p>Old words.</p>"] });
    expect(readbackPreImage(plan, { ok: true, status: 200, data: [] })).toBeUndefined();
    expect(readbackPreImage(plan, { ok: false, status: 500 })).toBeUndefined();
    expect(readbackPreImage({ ...plan, assertions: [] }, record("<p>Old words.</p>"))).toBeUndefined();
  });
});

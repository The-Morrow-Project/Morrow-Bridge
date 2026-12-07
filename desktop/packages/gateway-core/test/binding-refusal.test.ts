import { describe, expect, it } from "vitest";
import { asGuardRefusal, isGuardRefusal, stagedEgressPrivacy } from "../src/privacy.js";

const page = { title: "Week one", body: "Read pages 4-6." };

function staged(error: Error) {
  return stagedEgressPrivacy({
    toolName: "canvas_show_page_courses",
    dataClass: "course",
    request: { course_id: "42" },
    load: () => page,
    ground: async () => { throw error; },
    fallback: (value) => ({ ...value, fallback: true }),
  });
}

describe("binding refusals and the teaching-content fallback", () => {
  it("keeps the message and marks only the error it is given", () => {
    const error = asGuardRefusal(new Error("privacy_browser_binding_unverified"));
    expect(error.message).toBe("privacy_browser_binding_unverified");
    expect(isGuardRefusal(error)).toBe(true);
    expect(isGuardRefusal(new Error("privacy_browser_binding_unverified"))).toBe(false);
    expect(isGuardRefusal("privacy_browser_binding_unverified")).toBe(false);
  });

  it("lets a roster that could not answer take the plain-scrub fallback", async () => {
    const outcome = await staged(new Error("learner_roster_source_unavailable"));
    expect(outcome.stage).toBe("structured_only");
    expect(outcome.value).toMatchObject({ fallback: true });
  });

  it("never turns an unproven course connection into a fallback result", async () => {
    await expect(staged(asGuardRefusal(new Error("privacy_browser_binding_unverified"))))
      .rejects.toThrow("privacy_browser_binding_unverified");
  });
});

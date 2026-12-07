import { describe, expect, it } from "vitest";
import { batchEditAuthorized } from "../src/morrow-runtime.js";

// A Canvas Edit course can cover `canvas_update_module_item` under its modules bundle. Without a
// forced review such a child auto-approves, so a copy-fix batch could run with no review at all.
const editAuthority = { authorization: { kind: "edit_scope" as const } };

describe("forced review seam", () => {
  it("sends a module-item child under an Edit bundle to awaiting_approval when forceReview is set", () => {
    // Every child is in edit_scope, yet forceReview must win.
    expect(batchEditAuthorized(true, 1, [editAuthority])).toBe(false);
    const expectedState = batchEditAuthorized(true, 1, [editAuthority]) ? "approved" : "awaiting_approval";
    expect(expectedState).toBe("awaiting_approval");
  });

  it("keeps the existing auto-approval when review is not forced", () => {
    expect(batchEditAuthorized(undefined, 2, [editAuthority, editAuthority])).toBe(true);
    expect(batchEditAuthorized(false, 2, [editAuthority, editAuthority])).toBe(true);
  });

  it("requires review when any child falls outside edit_scope even without a force flag", () => {
    expect(batchEditAuthorized(undefined, 2, [editAuthority, { authorization: { kind: "review" } }])).toBe(false);
    expect(batchEditAuthorized(undefined, 0, [])).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import {
  effectivePublished,
  modulePrerequisiteRefusal,
  placeholderRefusals,
  publishPlaceholderRefusals,
  publishRefusalMessage,
  type PlaceholderRefusal,
} from "../src/publish-integrity.js";

const marked = (title: string, field = "title"): PlaceholderRefusal[] => placeholderRefusals(title, field);

describe("placeholderRefusals", () => {
  it.each([
    ["Week 3.# Reading", "number_hash"],
    ["Lab 2.x", "number_x"],
    ["TODO Weekly check", "todo_marker"],
    ["Todo: week 2", "todo_marker"],
    ["[INSERT DATE] Quiz", "bracketed_span"],
    ["[Insert title]", "bracketed_span"],
    ["Lorem ipsum reading", "lorem"],
    ["Untitled assignment", "untitled"],
  ])("refuses %s as %s", (title, marker) => {
    expect(marked(title).map((entry) => entry.marker)).toContain(marker);
  });

  it.each([
    "Week 1. X-Ray Basics",
    "Assignment #3",
    "Chapter 2.5 Review",
    "Module 1. #1: Introduction",
    "Essay Draft 1",
    "Test 1",
    "Water Cycle Lab",
  ])("allows %s", (title) => {
    expect(marked(title)).toEqual([]);
  });

  it("carries the marker class, reason and field only", () => {
    expect(marked("Lab 2.x", "name")).toEqual([{ reason: "build_placeholder", marker: "number_x", field: "name" }]);
  });
});

describe("refusal copy", () => {
  const titles: ReadonlyArray<readonly [string, string]> = [
    ["Week 3.# Reading", "Reading"],
    ["Lab 2.x", "Lab"],
    ["TODO Weekly check", "Weekly"],
    ["[INSERT DATE] Quiz", "Quiz"],
    ["Lorem ipsum reading", "ipsum"],
    ["Untitled assignment", "assignment"],
  ];

  it("never names the checked title", () => {
    for (const [title, excerpt] of titles) {
      const message = publishRefusalMessage(marked(title));
      expect(message).not.toContain(title);
      expect(message).not.toContain(excerpt);
    }
  });

  it("names the marker class in plain words", () => {
    expect(publishRefusalMessage(marked("TODO Weekly check"))).toBe("This title still has a placeholder (TODO marker). Change it before you publish.");
    expect(publishRefusalMessage(marked("Lab 2.x", "name"))).toBe("This name still has a placeholder (numbering placeholder). Change it before you publish.");
  });

  it("proves the title-leak guard bites on a seeded leak (seeded failing case)", () => {
    const title = "TODO Weekly check";
    const clean = marked(title);
    const leaky = [{ reason: "build_placeholder", marker: "todo_marker" as const, field: title }];
    const leaks = (refusals: readonly PlaceholderRefusal[]) => refusals.some((entry) => JSON.stringify(entry).includes(title));
    expect(leaks(clean)).toBe(false);
    expect(leaks(leaky)).toBe(true);
  });
});

describe("effectivePublished", () => {
  it("reads an explicit published flag through the object wrapper", () => {
    expect(effectivePublished({ wiki_page: { title: "Week 1", wiki_page_published: true } })).toBe("explicit_true");
    expect(effectivePublished({ wiki_page: { title: "Week 1", wiki_page_published: false } })).toBe("explicit_false");
    expect(effectivePublished({ assignment: { name: "Lab 1", published: false } })).toBe("explicit_false");
  });

  it("treats a title change on an already published object as published", () => {
    expect(effectivePublished({ assignment: { name: "Lab 2.x" } }, true)).toBe("explicit_true");
    expect(effectivePublished({ assignment: { name: "Lab 2.x" } }, false)).toBe("explicit_false");
    expect(effectivePublished({ assignment: { name: "Lab 2.x" } })).toBe("unknown");
  });

  it("is unknown for a write that changes no name and sets no published flag", () => {
    expect(effectivePublished({ assignment: { points_possible: 40 } })).toBe("unknown");
  });
});

describe("publishPlaceholderRefusals", () => {
  it("allows a draft that carries a placeholder", () => {
    const fields = { wiki_page: { title: "TODO Reading", wiki_page_published: false } };
    expect(effectivePublished(fields)).toBe("explicit_false");
    expect(publishPlaceholderRefusals(fields, "TODO Reading", undefined, "title")).toEqual([]);
  });

  it("refuses publishing a placeholder title", () => {
    const fields = { assignment: { name: "Lab 2.x", published: true } };
    expect(publishPlaceholderRefusals(fields, "Lab 2.x", undefined, "name").map((entry) => entry.marker)).toEqual(["number_x"]);
  });

  it("checks an already published title change even when the write does not set published", () => {
    const fields = { assignment: { name: "Lab 2.x" } };
    expect(publishPlaceholderRefusals(fields, "Lab 2.x", true, "name").map((entry) => entry.marker)).toEqual(["number_x"]);
  });
});

describe("modulePrerequisiteRefusal", () => {
  it("refuses a module whose prerequisite is unpublished", () => {
    const modules = [
      { id: "1", published: false, prerequisites: [] },
      { id: "2", published: true, prerequisites: [{ id: "1" }] },
    ];
    const refusal = modulePrerequisiteRefusal(modules, "2");
    expect(refusal).toEqual({
      reason: "unpublished_prerequisite",
      message: "Students cannot open this module because a module it needs first is unpublished.",
    });
    expect(JSON.stringify(refusal)).not.toContain("Module");
  });

  it("allows a module whose prerequisites are published or unreadable", () => {
    expect(modulePrerequisiteRefusal([
      { id: "1", published: true },
      { id: "2", published: true, prerequisites: [{ module_id: "1" }] },
    ], "2")).toBeNull();
    expect(modulePrerequisiteRefusal([
      { id: "2", published: true, prerequisites: [{ id: "99" }] },
    ], "2")).toBeNull();
  });

  it("accepts bare prerequisite ids and numeric ids", () => {
    expect(modulePrerequisiteRefusal([
      { id: 1, published: false },
      { id: 2, published: true, prerequisites: [1] },
    ], "2")).toMatchObject({ reason: "unpublished_prerequisite" });
  });
});

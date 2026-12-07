import { describe, expect, it } from "vitest";
import { tableCaptionPreview, tableCaptionReviewSentence } from "../src/page-correction.js";

const table = "<table><tr><th>Week</th><th>Topic</th></tr><tr><td>Cells</td><td>Transport</td></tr></table>";

describe("the A-1 review preview", () => {
  it("reports the caption added to a table the patch changes", () => {
    const body = `<p>Read this first.</p>${table}`;
    expect(tableCaptionPreview(body, "Cells", "Cell membranes")).toEqual({ added: 1, captions: ["Week, Topic"] });
    expect(tableCaptionReviewSentence(body, "Cells", "Cell membranes")).toBe('The change also adds a table caption: "Week, Topic".');
  });

  it("reports no caption for a table the patch leaves untouched", () => {
    const body = `<p>Cells are small.</p>${table}`;
    expect(tableCaptionPreview(body, "small", "tiny")).toEqual({ added: 0, captions: [] });
    expect(tableCaptionReviewSentence(body, "small", "tiny")).toBe("");
  });

  it("adds no caption when the table already has one", () => {
    const body = "<table><caption>Existing</caption><tr><th>Week</th></tr><tr><td>Cells</td></tr></table>";
    expect(tableCaptionPreview(body, "Cells", "Cell membranes")).toEqual({ added: 0, captions: [] });
  });

  it("never puts the body in the sentence", () => {
    const sentence = tableCaptionReviewSentence(`<p>Read this first.</p>${table}`, "Cells", "Cell membranes");
    expect(sentence).not.toContain("<table");
    expect(sentence).not.toContain("Read this first");
    expect(sentence).toContain("Week, Topic");
  });

  it("returns no preview when the anchor is absent", () => {
    expect(tableCaptionPreview(table, "missing phrase", "new")).toEqual({ added: 0, captions: [] });
  });
});

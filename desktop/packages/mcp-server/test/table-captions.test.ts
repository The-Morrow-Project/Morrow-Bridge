import { describe, expect, it } from "vitest";
import { ensureTableCaptions } from "../src/table-captions.js";

const headerTable = (headers: string[]): string => `<table><thead><tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr></thead><tbody><tr><td>one</td></tr></tbody></table>`;

describe("ensureTableCaptions", () => {
  it("captions a data table from its column headers", () => {
    const result = ensureTableCaptions(headerTable(["Week", "Topic", "Due"]));
    expect(result.added).toBe(1);
    expect(result.captions).toEqual(["Week, Topic, Due"]);
    expect(result.body).toContain("<table><caption>Week, Topic, Due</caption><thead>");
  });

  it("uses the nearest heading when the table has no column headers", () => {
    const result = ensureTableCaptions("<h3>Cell Transport</h3><table><tr><td>one</td></tr></table>");
    expect(result.captions).toEqual(["Cell Transport"]);
  });

  it("uses the last heading before the table", () => {
    const result = ensureTableCaptions("<h2>Old</h2><p>Text</p><h2>Cell Transport</h2><table><tr><td>one</td></tr></table>");
    expect(result.captions).toEqual(["Cell Transport"]);
  });

  it("uses the summary attribute when there is no header or heading", () => {
    const result = ensureTableCaptions('<table summary="Enrollment by week"><tr><td>one</td></tr></table>');
    expect(result.captions).toEqual(["Enrollment by week"]);
  });

  it("skips a layout table", () => {
    const body = '<table role="presentation"><tr><th>Week</th></tr></table>';
    expect(ensureTableCaptions(body)).toEqual({ body, added: 0, captions: [] });
  });

  it("skips a table with an aria label", () => {
    const body = '<table aria-label="Layout grid"><tr><th>Week</th></tr></table>';
    expect(ensureTableCaptions(body).added).toBe(0);
  });

  it("leaves an existing caption untouched", () => {
    const body = "<table><caption>Already named</caption><tr><th>Week</th></tr></table>";
    expect(ensureTableCaptions(body)).toEqual({ body, added: 0, captions: [] });
  });

  it("leaves a table unchanged from previous untouched", () => {
    const body = headerTable(["Week", "Topic"]);
    expect(ensureTableCaptions(body, body)).toEqual({ body, added: 0, captions: [] });
  });

  it("captions only the duplicate identical table that is new", () => {
    const table = headerTable(["Week", "Topic"]);
    const result = ensureTableCaptions(`${table}${table}`, table);
    expect(result.added).toBe(1);
    expect(result.body.match(/<caption>/gu)).toHaveLength(1);
  });

  it("adds no caption when there is no header, heading, or summary", () => {
    const body = "<table><tr><td>one</td></tr></table>";
    expect(ensureTableCaptions(body)).toEqual({ body, added: 0, captions: [] });
  });

  it("never captions a table with the bare word Table", () => {
    const body = "<table><tr><td>one</td></tr></table>";
    expect(ensureTableCaptions(body).added).toBe(0);
    expect(JSON.stringify(ensureTableCaptions(body))).not.toContain(">Table<");
  });

  it("gives a nested table no separate caption", () => {
    const body = "<table><tr><th>Outer</th></tr><tr><td><table><tr><th>Inner</th></tr></table></td></tr></table>";
    const result = ensureTableCaptions(body);
    expect(result.added).toBe(1);
    expect(result.captions).toEqual(["Outer, Inner"]);
    expect(result.body.match(/<caption>/gu)).toHaveLength(1);
    expect(result.body.indexOf("<caption>Outer, Inner</caption>")).toBeLessThan(result.body.indexOf("<table><tr><th>Inner"));
  });

  it("does not treat a row header as a column header", () => {
    const result = ensureTableCaptions('<table><tr><th scope="row">Monday</th><th>Topic</th></tr></table>');
    expect(result.captions).toEqual(["Topic"]);
  });

  it("uses the heading when every header is a row header", () => {
    const result = ensureTableCaptions('<h4>Schedule</h4><table><tr><th scope="rowgroup">Monday</th></tr></table>');
    expect(result.captions).toEqual(["Schedule"]);
  });

  it("ignores headers beyond the fourth", () => {
    const result = ensureTableCaptions(headerTable(["One", "Two", "Three", "Four", "Five"]));
    expect(result.captions).toEqual(["One, Two, Three, Four"]);
  });

  it("decodes entities and escapes the caption text", () => {
    const result = ensureTableCaptions(headerTable(["Cells &amp; Tissues"]));
    expect(result.captions).toEqual(["Cells & Tissues"]);
    expect(result.body).toContain("<caption>Cells &amp; Tissues</caption>");
  });

  it("skips a table whose caption matches a learner label", () => {
    const body = headerTable(["Ana Ruiz"]);
    const result = ensureTableCaptions(body, undefined, { skipCaption: (text) => text === "Ana Ruiz" });
    expect(result).toEqual({ body, added: 0, captions: [] });
  });

  it("keeps a table's attributes before the caption", () => {
    const result = ensureTableCaptions('<table class="grid"><tr><th>Week</th></tr></table>');
    expect(result.body).toContain('<table class="grid"><caption>Week</caption>');
  });

  it("reads multiline column headers and multiline preceding headings", () => {
    const multiTh = ensureTableCaptions("<table><tr><th>\nWeek\n</th><th>Topic</th></tr></table>");
    expect(multiTh.captions).toEqual(["Week, Topic"]);

    const singleTh = ensureTableCaptions("<table><tr><th>\nSummary\n</th></tr></table>");
    expect(singleTh.captions).toEqual(["Summary"]);

    const multiHeading = ensureTableCaptions("<h3>\nCell\nTransport\n</h3><table><tr><td>one</td></tr></table>");
    expect(multiHeading.captions).toEqual(["Cell Transport"]);
  });

  it("decodes full HTML5 named entities with case sensitivity and escapes caption output", () => {
    const accented = ensureTableCaptions(headerTable(["Caf&eacute;"]));
    expect(accented.captions).toEqual(["Caf\u00e9"]);
    expect(accented.body).toContain("<caption>Caf\u00e9</caption>");
    expect(accented.body).not.toContain("Caf&amp;eacute;");

    const upper = ensureTableCaptions(headerTable(["&Eacute;tat"]));
    expect(upper.captions).toEqual(["\u00c9tat"]);

    const dashAndMath = ensureTableCaptions(headerTable(["A&hellip;B", "x &notin; S", "A&nbsp;B", "A &gt; B"]));
    expect(dashAndMath.captions).toEqual(["A\u2026B, x \u2209 S, A B, A > B"]);
    expect(dashAndMath.body).toContain("<caption>A\u2026B, x \u2209 S, A B, A &gt; B</caption>");
  });

  it("handles single-quoted summary and unquoted scope=rowgroup", () => {
    const summaryResult = ensureTableCaptions("<table summary='Enrollment by week'><tr><td>one</td></tr></table>");
    expect(summaryResult.captions).toEqual(["Enrollment by week"]);

    const rowgroupResult = ensureTableCaptions("<h4>Schedule</h4><table><tr><th scope=rowgroup>Monday</th></tr></table>");
    expect(rowgroupResult.captions).toEqual(["Schedule"]);
  });

  it("proves the previous-body guard bites on a wholesale pass (seeded failing case)", () => {
    const body = headerTable(["Week", "Topic"]);
    const correct = ensureTableCaptions(body, body);
    const refusesPrevious = ensureTableCaptions(body);
    expect(correct.added).toBe(0);
    expect(refusesPrevious.added).toBe(1);
    expect(refusesPrevious.body).not.toBe(correct.body);
  });
});

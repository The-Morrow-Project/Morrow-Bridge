import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * R8-1: the product calls the resting mode "Ask first", and the settings page
 * "Courses & access". The approval surface must never show the retired "Plan"
 * name again. This guard reads the three sources that carry approval copy,
 * strips comments and import type names, and fails on any whole-word "Plan"
 * that could reach a person as visible text.
 */
const SOURCES = ["approval-server.ts", "edit-access.ts", "server-instructions.ts"] as const;

function sourceText(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../src/${name}`, import.meta.url)), "utf8");
}

/** Comments may talk about "Plan"; only visible strings are guarded. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

function wholeWordPlanHits(source: string): number[] {
  const lines = stripComments(source).split("\n");
  const hits: number[] = [];
  lines.forEach((line, index) => {
    if (/\bPlan\b/.test(line)) hits.push(index + 1);
  });
  return hits;
}

describe("R8-1 approval copy guard", () => {
  for (const name of SOURCES) {
    it(`keeps whole-word visible "Plan" out of ${name}`, () => {
      expect(wholeWordPlanHits(sourceText(name))).toEqual([]);
    });
  }

  it("fails on the retired copy so the guard cannot pass vacuously", () => {
    expect(wholeWordPlanHits(String.raw`const kept = "Kept in Plan";`)).toEqual([1]);
    expect(wholeWordPlanHits("// Plan is allowed in a comment\nconst copy = \"Ask first\";")).toEqual([]);
  });
});

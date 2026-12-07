import { describe, expect, it } from "vitest";
import type { ToolAnnotations } from "@morrow/contracts";
import {
  buildSourceCatalog,
  parseSourceCatalog,
  reconcileCatalogs,
} from "../src/index.js";

const emptySchema = { type: "object", properties: {} };
const idSchema = {
  type: "object",
  properties: { id: { type: "string" } },
  required: ["id"],
};

function catalog(id: string, tools: {
  name: string;
  inputSchema?: Record<string, unknown>;
  annotations?: ToolAnnotations;
}[]) {
  return buildSourceCatalog({
    id,
    label: id,
    kind: "synthetic",
    revision: "test",
    capturedAt: "2026-09-03T00:00:00.000Z",
  }, tools.map((tool) => ({
    name: tool.name,
    inputSchema: tool.inputSchema ?? emptySchema,
    ...(tool.annotations ? { annotations: tool.annotations } : {}),
  })));
}

describe("source catalogs", () => {
  it("refuses a missing or invalid tool schema instead of widening input admission", () => {
    for (const inputSchema of [undefined, null, "invalid", [], 42, { type: "array" }]) {
      expect(() => buildSourceCatalog({ id: "fixture", label: "Fixture", kind: "synthetic" },
        [{ name: "fixture_read", inputSchema: inputSchema as any }])).toThrow(/schema/i);
    }
    expect(buildSourceCatalog({ id: "fixture", label: "Fixture", kind: "synthetic" },
      [{ name: "fixture_read", inputSchema: {} }]).tools[0]!.inputSchema).toEqual({ type: "object" });
  });
  it("builds a timestamp-independent digest and verifies it on parse", () => {
    const first = buildSourceCatalog({
      id: "example-platform",
      label: "ExamplePlatform",
      kind: "synthetic",
      capturedAt: "2026-09-03T00:00:00.000Z",
    }, [{ name: "canvas_page_get", inputSchema: emptySchema }]);
    const second = buildSourceCatalog({
      id: "example-platform",
      label: "ExamplePlatform",
      kind: "synthetic",
      capturedAt: "2026-09-04T00:00:00.000Z",
    }, [{ name: "canvas_page_get", inputSchema: emptySchema }]);

    expect(first.digest).toBe(second.digest);
    expect(parseSourceCatalog(first)).toEqual(first);
    expect(() => parseSourceCatalog({ ...first, count: 99 })).toThrow("count mismatch");
  });
});

describe("reconcileCatalogs", () => {
  it("selects a compatible exact-name tool by source priority and preserves source-only rows", () => {
    const report = reconcileCatalogs([
      catalog("example-platform", [
        { name: "canvas_page_get" },
        { name: "example_platform_only" },
      ]),
      catalog("morrow-legacy", [
        { name: "canvas_page_get" },
        { name: "morrow_only" },
      ]),
    ], {
      generatedAt: "2026-09-03T00:00:00.000Z",
      sourcePriority: ["example-platform", "morrow-legacy"],
    });

    const shared = report.rows.find((row) => row.id === "exact:canvas_page_get");
    expect(shared).toMatchObject({
      kind: "exact_name",
      status: "compatible",
      selected: { sourceId: "example-platform", toolName: "canvas_page_get" },
      reviewRequired: false,
    });
    expect(report.counts.sourceOnlyBySource).toEqual({
      "example-platform": 1,
      "morrow-legacy": 1,
    });
  });

  it("refuses to select an exact-name contract drift", () => {
    const report = reconcileCatalogs([
      catalog("example-platform", [{ name: "canvas_page_get", inputSchema: emptySchema }]),
      catalog("morrow-legacy", [{ name: "canvas_page_get", inputSchema: idSchema }]),
    ]);
    expect(report.rows[0]).toMatchObject({
      status: "contract_drift",
      selected: null,
      reviewRequired: true,
    });
  });

  it.each([
    ["read-only", { readOnlyHint: true }, { readOnlyHint: false }],
    ["destructive", { destructiveHint: false }, { destructiveHint: true }],
    ["idempotence", { idempotentHint: true }, { idempotentHint: false }],
  ] as const)("leaves exact-name %s annotation drift unresolved and unselected", (_label, first, second) => {
    const report = reconcileCatalogs([
      catalog("example-platform", [{ name: "canvas_page_get", annotations: first }]),
      catalog("morrow-legacy", [{ name: "canvas_page_get", annotations: second }]),
    ]);
    expect(report.rows[0]).toMatchObject({
      status: "contract_drift",
      selected: null,
      reviewRequired: true,
      annotationsAligned: false,
    });
    expect(report.counts.reviewRequired).toBe(1);
  });

  it("keeps an open-world-only annotation difference compatible", () => {
    const report = reconcileCatalogs([
      catalog("example-platform", [{ name: "canvas_page_get", annotations: { readOnlyHint: true, openWorldHint: false } }]),
      catalog("morrow-legacy", [{ name: "canvas_page_get", annotations: { readOnlyHint: true, openWorldHint: true } }]),
    ]);
    expect(report.rows[0]).toMatchObject({
      status: "compatible",
      selected: { sourceId: "example-platform", toolName: "canvas_page_get" },
      reviewRequired: false,
      annotationsAligned: false,
    });
  });

  it("joins differently named tools only through an explicit alias rule", () => {
    const report = reconcileCatalogs([
      catalog("example-platform", [{ name: "canvas_pages_list" }]),
      catalog("morrow-legacy", [{ name: "list_pages" }]),
    ], {
      aliases: [{
        id: "canvas.pages.list",
        publicName: "canvas_pages_list",
        preferredSourceId: "example-platform",
        reason: "Both tools list Canvas pages in one course.",
        members: [
          { sourceId: "example-platform", toolName: "canvas_pages_list" },
          { sourceId: "morrow-legacy", toolName: "list_pages" },
        ],
      }],
    });

    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({
      kind: "alias",
      status: "compatible",
      publicName: "canvas_pages_list",
      selected: { sourceId: "example-platform", toolName: "canvas_pages_list" },
    });
  });

  it("does not let a schema-drift rule override authority annotation drift", () => {
    const report = reconcileCatalogs([
      catalog("example-platform", [{ name: "canvas_pages_list", annotations: { readOnlyHint: true } }]),
      catalog("morrow-legacy", [{ name: "list_pages", annotations: { readOnlyHint: false } }]),
    ], {
      aliases: [{
        id: "canvas.pages.list",
        publicName: "canvas_pages_list",
        preferredSourceId: "example-platform",
        reason: "Both tools list Canvas pages in one course.",
        allowContractDrift: true,
        members: [
          { sourceId: "example-platform", toolName: "canvas_pages_list" },
          { sourceId: "morrow-legacy", toolName: "list_pages" },
        ],
      }],
    });

    expect(report.rows[0]).toMatchObject({
      kind: "alias",
      status: "contract_drift",
      selected: null,
      reviewRequired: true,
      annotationsAligned: false,
    });
  });

  it("still permits an explicit schema-only drift when authority annotations align", () => {
    const report = reconcileCatalogs([
      catalog("example-platform", [{ name: "canvas_pages_list", inputSchema: emptySchema, annotations: { readOnlyHint: true } }]),
      catalog("morrow-legacy", [{ name: "list_pages", inputSchema: idSchema, annotations: { readOnlyHint: true } }]),
    ], {
      aliases: [{
        id: "canvas.pages.list",
        publicName: "canvas_pages_list",
        preferredSourceId: "example-platform",
        reason: "The reviewed alias accounts for the schema difference.",
        allowContractDrift: true,
        members: [
          { sourceId: "example-platform", toolName: "canvas_pages_list" },
          { sourceId: "morrow-legacy", toolName: "list_pages" },
        ],
      }],
    });

    expect(report.rows[0]).toMatchObject({
      status: "compatible_by_rule",
      selected: { sourceId: "example-platform", toolName: "canvas_pages_list" },
      reviewRequired: false,
      annotationsAligned: true,
    });
  });

  it("fails when an alias claims a tool that is not in its source catalog", () => {
    expect(() => reconcileCatalogs([
      catalog("example-platform", [{ name: "canvas_pages_list" }]),
      catalog("morrow-legacy", [{ name: "list_pages" }]),
    ], {
      aliases: [{
        id: "bad.alias",
        publicName: "canvas_pages_list",
        preferredSourceId: "example-platform",
        reason: "Invalid fixture.",
        members: [
          { sourceId: "example-platform", toolName: "missing" },
          { sourceId: "morrow-legacy", toolName: "list_pages" },
        ],
      }],
    })).toThrow("references missing tool");
  });

  it("refuses an alias that would reintroduce a held provider", () => {
    expect(() => reconcileCatalogs([
      catalog("example-platform", [{ name: "canvas_pages_list" }]),
      catalog("morrow-legacy", [{ name: "list_pages" }]),
    ], {
      aliases: [{
        id: "held.alias",
        publicName: "canvas_pages_list",
        preferredSourceId: "example-platform",
        reason: "Invalid held-provider alias.",
        members: [
          { sourceId: "example-platform", toolName: "canvas_pages_list" },
          { sourceId: "morrow-legacy", toolName: "connect_pages_list" },
        ],
      }],
    })).toThrow("held provider");
    expect(() => reconcileCatalogs([
      catalog("example-platform", [{ name: "canvas_pages_list" }]),
      catalog("morrow-legacy", [{ name: "list_pages" }]),
    ], {
      aliases: [{
        id: "safe.alias",
        publicName: "connect_pages_list",
        preferredSourceId: "example-platform",
        reason: "Invalid public alias.",
        members: [
          { sourceId: "example-platform", toolName: "canvas_pages_list" },
          { sourceId: "morrow-legacy", toolName: "list_pages" },
        ],
      }],
    })).toThrow("held provider");
  });
});

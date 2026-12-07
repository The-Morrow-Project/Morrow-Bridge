import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildLocalCanvasConfig } from "../../client-config/src/index.js";
import { parseGatewayConfig } from "../src/config.js";
import { GatewayRuntime } from "../src/runtime.js";

const root = resolve("../..");
const request = { _morrow: { source_binding_id: "canvas-session" } };

describe("direct gateway teaching-content fallback", () => {
  let directory = "";
  let runtime: GatewayRuntime | undefined;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "morrow-teaching-fallback-"));
    const config = parseGatewayConfig(buildLocalCanvasConfig(root, process.execPath, directory));
    runtime = await GatewayRuntime.connect(config, { journalPath: ":memory:" });
  }, 60_000);

  afterAll(async () => {
    await runtime?.close().catch(() => undefined);
    rmSync(directory, { recursive: true, force: true });
  });

  it("returns a page read through the plain scrub when the bridge cannot ground the roster", async () => {
    const result = await runtime!.redactMcpEgress({
      content: [{ type: "text", text: "Read pages 4-6." }],
      structuredContent: {
        title: "Week one",
        body: "SSN 123-45-6789. Call 954-555-0142. student_id 98765.",
        author: { id: 98765, name: "Jane Doe", email: "jane@example.test" },
      },
    }, request, { bound: false, toolName: "canvas_show_page_courses" });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const text = JSON.stringify(result);
    expect(text).toContain("[SSN removed]");
    expect(text).toContain("[phone removed]");
    expect(text).toContain("[student ID removed]");
    expect(text).toContain("names may not be masked");
    expect(text).not.toContain("Jane Doe");
    expect(text).not.toContain("jane@example.test");
  });

  it("keeps a submission read withheld when the bridge cannot ground the roster", async () => {
    const result = await runtime!.redactMcpEgress({
      content: [{ type: "text", text: "Submission for Jane Doe" }],
      structuredContent: { submission: { user_id: 98765, score: 3 } },
    }, request, { bound: false, toolName: "canvas_get_single_submission_courses" });
    expect(result.isError).toBe(true);
  });

  it("fails closed on a learner include and a learner id argument", async () => {
    for (const args of [{ ...request, include: ["submission"] }, { ...request, student_id: 98765 }]) {
      const result = await runtime!.redactMcpEgress({
        content: [{ type: "text", text: "Week one" }],
        structuredContent: { title: "Week one", body: "Read pages 4-6." },
      }, args, { bound: false, toolName: "canvas_show_page_courses" });
      expect(result.isError, JSON.stringify(args)).toBe(true);
    }
  });
});

describe("publicSourceResult deny block", () => {
  let directory = "";
  let runtime: GatewayRuntime | undefined;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "morrow-source-deny-"));
    const config = parseGatewayConfig(buildLocalCanvasConfig(root, process.execPath, directory));
    runtime = await GatewayRuntime.connect(config, { journalPath: ":memory:" });
  }, 60_000);

  afterAll(async () => {
    await runtime?.close().catch(() => undefined);
    rmSync(directory, { recursive: true, force: true });
  });

  function pageMapping() {
    const mapping = runtime!.catalog.tools.find((tool) => tool.upstreamName === "canvas_show_page_courses");
    if (!mapping) throw new Error("canvas_show_page_courses is missing from the catalog");
    return mapping;
  }

  function publicSourceResult() {
    return (runtime as unknown as {
      publicSourceResult: (
        mapping: unknown,
        request: Readonly<Record<string, unknown>>,
        raw: Record<string, unknown>,
        options: Record<string, unknown>,
      ) => Promise<Record<string, unknown>>;
    }).publicSourceResult.bind(runtime);
  }

  const raw = {
    content: [{ type: "text", text: "Week one" }],
    structuredContent: { title: "Week one", body: "Read pages 4-6." },
  };

  it("withholds a teaching route whose include asks for submissions", async () => {
    const result = await publicSourceResult()(pageMapping(), { course_id: "42", include: ["submissions"] }, raw, {});
    expect(result.isError).toBe(true);
  });

  it("withholds a teaching route whose request names a student", async () => {
    const result = await publicSourceResult()(pageMapping(), { course_id: "42", student_id: 98765 }, raw, {});
    expect(result.isError).toBe(true);
  });

  it("returns the page through the plain scrub when the request asks for no learner data", async () => {
    const result = await publicSourceResult()(pageMapping(), { course_id: "42" }, raw, {});
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result)).toContain("names may not be masked");
  });
});

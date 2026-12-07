import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { JsonObject } from "@morrow/contracts";
import { isJsonObject } from "@morrow/contracts";
import { stableText } from "@morrow/canvas-api-catalog";
import { sha256Text } from "@morrow/contracts";
import {
  COURSE_ID,
  SOURCE_BINDING_ID,
  createStage2Harness,
  pageBodyDigest,
  type Stage2Harness,
} from "./fixtures/stage2-harness.js";

const CASE_TIMEOUT_MS = 30_000;

function operationId(result: JsonObject): string {
  const value = isJsonObject(result.structuredContent) ? result.structuredContent.operationId : undefined;
  if (typeof value !== "string") throw new Error("operation id missing");
  return value;
}

function problem(code: string) {
  return (result: JsonObject): unknown => {
    const structured = isJsonObject(result.structuredContent) ? result.structuredContent : {};
    const data = isJsonObject(structured.data) ? structured.data : {};
    return { phase: structured.phase, isError: result.isError, code: data.code, text: (result.content as { text?: string }[] | undefined)?.[0]?.text };
  };
}

describe("Stage 2 runtime activation: whole-body captions", () => {
  let harness: Stage2Harness;
  beforeAll(async () => {
    harness = await createStage2Harness();
  }, CASE_TIMEOUT_MS);
  afterAll(async () => {
    await harness?.close();
  });

  const unchangedTable = "<table><tr><th>Week</th><th>Topic</th></tr><tr><td>1</td><td>Cells</td></tr></table>";
  const newTable = "<table><tr><th>Lab</th><th>Due</th></tr><tr><td>1</td><td>Friday</td></tr></table>";

  it("captions a new whole-body assignment table and leaves an unchanged table alone", async () => {
    const live = `<p>Read this first.</p>${unchangedTable}`;
    harness.state.assignmentRead = {
      ...harness.state.assignmentRead,
      description: live,
    };
    const planned = await harness.runtime.call("canvas_edit_assignment", {
      course_id: COURSE_ID,
      id: "301",
      assignment_description: `<p>Read this first.</p>${unchangedTable}${newTable}`,
      _morrow: { source_binding_id: SOURCE_BINDING_ID },
    });
    const id = operationId(planned);
    const argumentsValue = harness.runtime.effects.get(id).plan.arguments as JsonObject;
    const body = String(argumentsValue.assignment_description);
    expect(body).toContain(`<caption>Lab, Due</caption>`);
    expect(body).toContain(unchangedTable);
    expect(body.indexOf(`<caption>Week, Topic</caption>`)).toBe(-1);
    const control = argumentsValue._morrow as JsonObject;
    expect(control.expected_body_sha256).toBe(sha256Text(stableText(live)));
  }, CASE_TIMEOUT_MS);

  it("captions a new whole-body page table and keeps the live-body digest", async () => {
    const live = `<p>Welcome.</p>${unchangedTable}`;
    harness.state.page = { ...harness.state.page, url: "welcome", body: live };
    const planned = await harness.runtime.call("canvas_update_create_page_courses", {
      course_id: COURSE_ID,
      url_or_id: "welcome",
      wiki_page_body: `<p>Welcome.</p>${unchangedTable}${newTable}`,
      _morrow: { source_binding_id: SOURCE_BINDING_ID },
    });
    const id = operationId(planned);
    const argumentsValue = harness.runtime.effects.get(id).plan.arguments as JsonObject;
    const body = String(argumentsValue.wiki_page_body);
    expect(body).toContain(`<caption>Lab, Due</caption>`);
    expect(body).toContain(unchangedTable);
    expect((argumentsValue._morrow as JsonObject).expected_body_sha256).toBe(pageBodyDigest(live));
  }, CASE_TIMEOUT_MS);
});

describe("Stage 2 runtime activation: publish integrity", () => {
  let harness: Stage2Harness;
  beforeAll(async () => {
    harness = await createStage2Harness();
  }, CASE_TIMEOUT_MS);
  afterAll(async () => {
    await harness?.close();
  });

  it("refuses a published write whose title still holds a placeholder and never echoes the title", async () => {
    const planned = await harness.runtime.call("canvas_edit_assignment", {
      course_id: COURSE_ID,
      id: "301",
      assignment_published: true,
      assignment_name: "Lab 2.x",
      _morrow: { source_binding_id: SOURCE_BINDING_ID },
    });
    const result = problem("")(planned) as { phase?: string; isError?: boolean; code?: string; text?: string };
    expect(result).toMatchObject({ phase: "rejected", isError: true, code: "publish_placeholder_refused" });
    expect(result.text).toContain("numbering placeholder");
    expect(JSON.stringify(planned)).not.toContain("Lab 2.x");
  }, CASE_TIMEOUT_MS);

  it("refuses a name change on an already published assignment", async () => {
    harness.state.assignmentRead = { ...harness.state.assignmentRead, published: true };
    const planned = await harness.runtime.call("canvas_edit_assignment", {
      course_id: COURSE_ID,
      id: "301",
      assignment_name: "TODO Revision",
      _morrow: { source_binding_id: SOURCE_BINDING_ID },
    });
    const result = problem("")(planned) as { code?: string; text?: string };
    expect(result.code).toBe("publish_placeholder_refused");
    expect(result.text).toContain("TODO marker");
    expect(JSON.stringify(planned)).not.toContain("TODO Revision");
  }, CASE_TIMEOUT_MS);

  it("allows a draft with a placeholder", async () => {
    const planned = await harness.runtime.call("canvas_edit_assignment", {
      course_id: COURSE_ID,
      id: "301",
      assignment_published: false,
      assignment_name: "TODO Draft",
      _morrow: { source_binding_id: SOURCE_BINDING_ID },
    });
    expect(problem("")(planned)).toMatchObject({ phase: "planned" });
  }, CASE_TIMEOUT_MS);

  it("refuses publishing a module whose prerequisite is unpublished without naming it", async () => {
    harness.state.modules = [
      { id: "601", name: "Secret Module", published: false, prerequisite_module_ids: ["602"] },
      { id: "602", name: "Hidden First", published: false },
    ];
    const planned = await harness.runtime.call("canvas_update_module", {
      course_id: COURSE_ID,
      id: "601",
      module_published: true,
      module_name: "Secret Module",
      _morrow: { source_binding_id: SOURCE_BINDING_ID },
    });
    const result = problem("")(planned) as { code?: string; text?: string };
    expect(result.code).toBe("module_prerequisite_unpublished");
    expect(result.text).toBe("Students cannot open this module because a module it needs first is unpublished.");
    expect(JSON.stringify(planned)).not.toContain("Secret Module");
    expect(JSON.stringify(planned)).not.toContain("Hidden First");
  }, CASE_TIMEOUT_MS);
});

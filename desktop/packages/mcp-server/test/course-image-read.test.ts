import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sha256Text, type JsonObject } from "@morrow/contracts";
import {
  ArtifactGenerationRegistry,
  LearnerRoster,
  LearnerVault,
  projectOutput,
  type OutputPrivacyContext,
} from "@morrow/gateway-core";
import {
  planClassicQuizDescriptionImageAltRepair,
  planClassicQuizQuestionImageAltRepair,
  planNewQuizAnswerFeedbackImageAltRepair,
  planNewQuizChoiceImageAltRepair,
  planNewQuizFeedbackImageAltRepair,
} from "../src/page-correction.js";
import {
  COURSE_IMAGE_READ_SCHEMA,
  COURSE_IMAGE_SCOPE_REFUSAL,
  readCourseImage,
  readCourseImageFromBody,
} from "../src/course-image-read.js";
import type { GatewayRuntime } from "../src/runtime.js";

const scope = {
  canvasOrigin: "https://school.instructure.com",
  account: "canvas:instructor",
  course: "42",
  principal: "instructor:7",
  profile: "private-full",
};

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9, 9]);
const pngDigest = createHash("sha256").update(png).digest("hex");

const words = [
  { text: "Student", start: 0, end: 7, box: [0, 0, 60, 20] },
  { text: "ID", start: 8, end: 10, box: [70, 0, 20, 20] },
  { text: "1234567", start: 11, end: 18, box: [100, 0, 80, 20] },
  { text: "Biology", start: 19, end: 26, box: [0, 30, 60, 20] },
  { text: "101", start: 27, end: 30, box: [70, 30, 20, 20] },
];

function readResult(data: JsonObject): JsonObject {
  return {
    structuredContent: {
      schema: "morrow.canvas-connector.result.v1",
      ok: true,
      commandKind: "invoke_read",
      result: { ok: true, sent: true, truncated: false, data },
    },
  };
}

function readyContext(): OutputPrivacyContext {
  const roster = new LearnerRoster();
  roster.register(scope, [{ id: "2", name: "Ana Ruiz" }]);
  return { learnerRoster: roster, learnerVault: new LearnerVault(":memory:"), learnerScope: scope };
}

interface FixtureOptions {
  readonly body?: string;
  readonly reads?: Readonly<Record<string, JsonObject>>;
  readonly ocr?: (url: string) => JsonObject;
  readonly scrub?: (args: JsonObject) => JsonObject;
  readonly context?: () => OutputPrivacyContext;
}

function fixture(options: FixtureOptions = {}) {
  const body = options.body ?? '<p>Course image</p><img src="/courses/42/files/9/preview">';
  const artifacts = new ArtifactGenerationRegistry();
  const clears: string[] = [];
  const scrubCalls: JsonObject[] = [];
  const ocrUrls: string[] = [];
  const readCalls: { readonly tool: string; readonly args: JsonObject }[] = [];
  const registryDigests: string[] = [];
  const runtime = {
    searchCatalog: ({ query }: { query: string }) => ({
      tools: [{
        publicName: query,
        upstreamName: query,
        upstreamId: "canvas-session",
        annotations: { readOnlyHint: !/^canvas_(?:edit|update|create|delete)/.test(query) },
      }],
    }),
    capabilityGet: () => ({ descriptor: { route: { backend: "canvas-connector" } } }),
    callSourceOwned: async (tool: string, args: JsonObject) => {
      readCalls.push({ tool, args });
      if (options.reads && Object.hasOwn(options.reads, tool)) {
        return readResult(options.reads[tool]!);
      }
      if (tool === "canvas_get_single_quiz") return readResult({ id: "77", course_id: "42", title: "Cell Structure Check", description: body });
      if (tool === "canvas_get_single_course_courses") return readResult({ id: "42", name: "Biology", body, syllabus_body: body });
      return readResult({
        id: "42",
        body,
        description: body,
        message: body,
        syllabus_body: body,
        question_text: body,
        entry: { item_body: body },
      });
    },
    loadCanvasCoursePrivacyContext: async () => (options.context ?? readyContext)(),
    callConnectorImageOcr: async (args: { url: string }) => {
      ocrUrls.push(args.url);
      if (options.ocr) return options.ocr(args.url);
      return {
        schema: "morrow.bridge.image-ocr.v1",
        ok: true,
        handle: "123e4567-e89b-12d3-a456-426614174000",
        words,
        width: 200,
        height: 100,
        ocr_status: "text_found",
      };
    },
    callConnectorImageScrub: async (args: JsonObject) => {
      if (args.clear === true) {
        clears.push(String(args.handle));
        return { schema: "morrow.bridge.image-scrub.v1", ok: true };
      }
      scrubCalls.push(args);
      if (options.scrub) return options.scrub(args);
      const maskIndexes = Array.isArray(args.mask_indexes) ? args.mask_indexes : [];
      return {
        schema: "morrow.bridge.image-scrub.v1",
        ok: true,
        image: png.toString("base64"),
        width: 200,
        height: 100,
        masked_word_count: maskIndexes.length,
        ocr_status: "text_found",
        digest: pngDigest,
      };
    },
    recordGeneratedArtifact: (bytes: Uint8Array) => {
      const digest = artifacts.record(Buffer.from(bytes));
      registryDigests.push(digest);
      return digest;
    },
    projectCourseImageResult: (value: JsonObject, context: OutputPrivacyContext, descriptor: unknown) =>
      projectOutput(value, { ...context, descriptor: descriptor as never, artifacts }),
    planOperationWithCurrentEditPermission: async () => ({ content: [], structuredContent: { effectState: "awaiting_approval" } }),
  };
  return { runtime: runtime as unknown as GatewayRuntime, clears, scrubCalls, ocrUrls, readCalls, registryDigests };
}

const pageInput = (imageIndex: number) => ({
  source_binding_id: "canvas:instructor",
  course_id: "42",
  source: { kind: "page" as const, id: "page-1" },
  image_index: imageIndex,
});

describe("course image reading", () => {
  it("OCR reads the words, masks the student id, and returns one scrubbed PNG", async () => {
    const { runtime, scrubCalls, clears, registryDigests } = fixture();
    const outcome = await readCourseImage(runtime, pageInput(1));
    expect(outcome.ok).toBe(true);
    expect(outcome.imageRead).toMatchObject({ status: "scrubbed", masked_word_count: 1 });
    expect(scrubCalls).toHaveLength(1);
    expect(scrubCalls[0]).toMatchObject({ handle: "123e4567-e89b-12d3-a456-426614174000", mask_indexes: [2] });
    expect(clears).toEqual([]);
    expect(registryDigests).toEqual([pngDigest]);
    const structured = outcome.result.structuredContent as JsonObject;
    expect(structured).toMatchObject({ schema: COURSE_IMAGE_READ_SCHEMA, ok: true, image_read: { status: "scrubbed" } });
    expect(Array.isArray(outcome.result.content)).toBe(true);
    expect((outcome.result.content as JsonObject[]).some((block) => block.type === "image")).toBe(true);
    expect(JSON.stringify(outcome.result)).not.toContain("1234567");
    expect(JSON.stringify(outcome.result)).not.toContain("Biology");
  });

  it("refuses a submissions URL and a non-Canvas host with the one sentence", async () => {
    const submissions = fixture({ body: '<img src="/courses/42/submissions/9">' });
    const submissionsOutcome = await readCourseImage(submissions.runtime, pageInput(1));
    expect(submissionsOutcome.status).toBe("image_unavailable");
    expect(JSON.stringify(submissionsOutcome.result)).toContain(COURSE_IMAGE_SCOPE_REFUSAL);

    const foreign = fixture({ body: '<img src="https://evil.example/courses/42/files/9">' });
    const foreignOutcome = await readCourseImage(foreign.runtime, pageInput(1));
    expect(foreignOutcome.status).toBe("image_unavailable");
    expect(JSON.stringify(foreignOutcome.result)).toContain(COURSE_IMAGE_SCOPE_REFUSAL);
  });

  it("refuses SVG before any OCR", async () => {
    const svg = fixture({ body: '<img src="/courses/42/files/9.svg">' });
    let ocrCalls = 0;
    (svg.runtime as unknown as { callConnectorImageOcr: () => unknown }).callConnectorImageOcr = async () => {
      ocrCalls += 1;
      return { schema: "morrow.bridge.image-ocr.v1", ok: false, status: "image_unavailable" };
    };
    const outcome = await readCourseImage(svg.runtime, pageInput(1));
    expect(outcome.status).toBe("image_unavailable");
    expect(ocrCalls).toBe(0);
  });

  it("withholds one image when OCR fails and still reads the second image", async () => {
    const twoImages = fixture({
      body: '<img src="/courses/42/files/1/preview"><img src="/courses/42/files/2/preview">',
      ocr: (url) => (url.includes("/files/1/")
        ? { schema: "morrow.bridge.image-ocr.v1", ok: false, status: "image_withheld_ocr_unavailable" }
        : {
          schema: "morrow.bridge.image-ocr.v1",
          ok: true,
          handle: "123e4567-e89b-12d3-a456-426614174000",
          words,
          width: 200,
          height: 100,
          ocr_status: "text_found",
        }),
    });
    const first = await readCourseImage(twoImages.runtime, pageInput(1));
    expect(first.status).toBe("image_withheld_ocr_unavailable");
    expect(first.imageRead).toMatchObject({ ok: false });
    expect(first.result.content).toBeDefined();
    expect((first.result.content as JsonObject[]).some((block) => block.type === "image")).toBe(false);
    const second = await readCourseImage(twoImages.runtime, pageInput(2));
    expect(second.ok).toBe(true);
  });

  it("withholds the image and clears the handle when the roster is unavailable", async () => {
    const roster = new LearnerRoster();
    const emptyRosterContext: OutputPrivacyContext = {
      learnerRoster: roster,
      learnerVault: new LearnerVault(":memory:"),
      learnerScope: scope,
    };
    const { runtime, clears } = fixture({ context: () => emptyRosterContext });
    const outcome = await readCourseImage(runtime, pageInput(1));
    expect(outcome.status).toBe("image_withheld_roster_unavailable");
    expect(outcome.imageRead).toMatchObject({ ok: false, status: "image_withheld_roster_unavailable" });
    expect((outcome.result.content as JsonObject[]).some((block) => block.type === "image")).toBe(false);
    expect(clears).toEqual(["123e4567-e89b-12d3-a456-426614174000"]);
  });

  it("withholds the image and clears the handle when painting fails", async () => {
    const { runtime, clears } = fixture({
      scrub: () => ({ schema: "morrow.bridge.image-scrub.v1", ok: false, status: "image_withheld" }),
    });
    const outcome = await readCourseImage(runtime, pageInput(1));
    expect(outcome.status).toBe("image_withheld");
    expect((outcome.result.content as JsonObject[]).some((block) => block.type === "image")).toBe(false);
    expect(clears).toEqual(["123e4567-e89b-12d3-a456-426614174000"]);
  });

  it("includes the scrubbed image in the Classic Quiz description alt plan when asked", async () => {
    const description = '<p>Review this quiz.</p><img src="/courses/42/files/18">';
    const { runtime } = fixture({ body: description });
    const result = await planClassicQuizDescriptionImageAltRepair(runtime, {
      source_binding_id: "canvas:instructor",
      course_id: "42",
      quiz_id: "77",
      expected_body_sha256: sha256Text(description),
      image_index: 1,
      image_src_sha256: sha256Text("/courses/42/files/18"),
      alt_text: "Cell structure diagram",
      decorative: false,
      include_images: true,
    });
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    expect((result.content as JsonObject[]).some((block) => block.type === "image")).toBe(true);
    expect(result.structuredContent).toMatchObject({
      effectState: "awaiting_approval",
      image_read: { ok: true, status: "scrubbed" },
    });
  });

  it("reads the nested answer image rather than the question stem for Classic Quiz answer alt repair", async () => {
    const answerHtml = '<p>Choice A</p><img src="/courses/42/files/22/preview">';
    const { runtime, ocrUrls } = fixture({
      reads: {
        canvas_get_single_course_courses: { id: "42", name: "Biology" },
        canvas_get_single_quiz_question: {
          id: "901",
          quiz_id: "77",
          question_name: "Question 1",
          question_type: "multiple_choice_question",
          points_possible: 2,
          position: 1,
          quiz_group_id: null,
          question_text: '<p>Stem</p><img src="/courses/42/files/10/preview">',
          correct_comments: "",
          incorrect_comments: "",
          neutral_comments: "",
          answers: [{ id: "801", text: "", html: answerHtml, weight: 100 }],
        },
      },
    });
    const result = await planClassicQuizQuestionImageAltRepair(runtime, {
      source_binding_id: "canvas:instructor",
      course_id: "42",
      quiz_id: "77",
      question_id: "901",
      answer_id: "801",
      answer_field: "html",
      expected_body_sha256: sha256Text(answerHtml),
      image_index: 1,
      image_src_sha256: sha256Text("/courses/42/files/22/preview"),
      alt_text: "Mitochondria diagram",
      decorative: false,
      include_images: true,
    });
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    expect(ocrUrls).toEqual(["https://school.instructure.com/courses/42/files/22/preview"]);
    expect((result.content as JsonObject[]).some((block) => block.type === "image")).toBe(true);
    expect(result.structuredContent).toMatchObject({ image_read: { ok: true, status: "scrubbed" } });
  });

  it("reads the exact nested body image for all three New Quiz nested alt-repair tools", async () => {
    const choiceHtml = '<p>Option</p><img src="/courses/42/files/31/preview">';
    const answerFeedbackHtml = '<p>Why</p><img src="/courses/42/files/32/preview">';
    const questionFeedbackHtml = '<p>Summary</p><img src="/courses/42/files/33/preview">';
    const newQuizReads: Readonly<Record<string, JsonObject>> = {
      canvas_get_single_course_courses: { id: "42", name: "Biology" },
      canvas_get_new_quiz: { id: "77", course_id: "42", title: "Cell Quiz" },
      canvas_get_quiz_item: {
        id: "501",
        entry_type: "Item",
        entry: {
          title: "Cell Item",
          interaction_type_slug: "choice",
          item_body: '<p>Stem</p><img src="/courses/42/files/10/preview">',
          interaction_data: { choices: [{ id: "choice-a", item_body: choiceHtml }] },
          answer_feedback: { "choice-a": answerFeedbackHtml },
          feedback: { correct: questionFeedbackHtml, incorrect: "<p>Try again</p>", neutral: "<p>Note</p>" },
        },
      },
    };

    const choiceFixture = fixture({ reads: newQuizReads });
    const choiceResult = await planNewQuizChoiceImageAltRepair(choiceFixture.runtime, {
      source_binding_id: "canvas:instructor",
      course_id: "42",
      quiz_id: "77",
      item_id: "501",
      choice_id: "choice-a",
      expected_body_sha256: sha256Text(choiceHtml),
      image_index: 1,
      image_src_sha256: sha256Text("/courses/42/files/31/preview"),
      alt_text: "Choice figure",
      decorative: false,
      include_images: true,
    });
    expect(choiceResult.isError, JSON.stringify(choiceResult.content)).not.toBe(true);
    expect(choiceFixture.ocrUrls).toEqual(["https://school.instructure.com/courses/42/files/31/preview"]);
    expect((choiceResult.content as JsonObject[]).some((block) => block.type === "image")).toBe(true);

    const answerFeedbackFixture = fixture({ reads: newQuizReads });
    const answerFeedbackResult = await planNewQuizAnswerFeedbackImageAltRepair(answerFeedbackFixture.runtime, {
      source_binding_id: "canvas:instructor",
      course_id: "42",
      quiz_id: "77",
      item_id: "501",
      choice_id: "choice-a",
      expected_body_sha256: sha256Text(answerFeedbackHtml),
      image_index: 1,
      image_src_sha256: sha256Text("/courses/42/files/32/preview"),
      alt_text: "Feedback diagram",
      decorative: false,
      include_images: true,
    });
    expect(answerFeedbackResult.isError, JSON.stringify(answerFeedbackResult.content)).not.toBe(true);
    expect(answerFeedbackFixture.ocrUrls).toEqual(["https://school.instructure.com/courses/42/files/32/preview"]);
    expect((answerFeedbackResult.content as JsonObject[]).some((block) => block.type === "image")).toBe(true);

    const feedbackFixture = fixture({ reads: newQuizReads });
    const feedbackResult = await planNewQuizFeedbackImageAltRepair(feedbackFixture.runtime, {
      source_binding_id: "canvas:instructor",
      course_id: "42",
      quiz_id: "77",
      item_id: "501",
      feedback_type: "correct",
      expected_body_sha256: sha256Text(questionFeedbackHtml),
      image_index: 1,
      image_src_sha256: sha256Text("/courses/42/files/33/preview"),
      alt_text: "Correct summary diagram",
      decorative: false,
      include_images: true,
    });
    expect(feedbackResult.isError, JSON.stringify(feedbackResult.content)).not.toBe(true);
    expect(feedbackFixture.ocrUrls).toEqual(["https://school.instructure.com/courses/42/files/33/preview"]);
    expect((feedbackResult.content as JsonObject[]).some((block) => block.type === "image")).toBe(true);
  });

  it("withholds when expectedSrcSha256 does not match the indexed body image", async () => {
    const { runtime, ocrUrls } = fixture();
    const outcome = await readCourseImageFromBody(runtime, {
      sourceBindingId: "canvas:instructor",
      courseId: "42",
      source: { kind: "page", id: "page-1" },
      body: '<p>Item</p><img src="/courses/42/files/9/preview">',
      imageIndex: 1,
      expectedSrcSha256: sha256Text("/courses/42/files/999/preview"),
    });
    expect(outcome.status).toBe("image_withheld");
    expect(ocrUrls).toEqual([]);
    expect((outcome.result.content as JsonObject[]).some((block) => block.type === "image")).toBe(false);
  });

  it("reads an assignment description image with the id parameter matching the catalog schema", async () => {
    const { runtime, readCalls, ocrUrls } = fixture({
      reads: {
        canvas_get_single_assignment: { id: "301", description: '<p>Lab</p><img src="/courses/42/files/45/preview">' },
      },
    });
    const outcome = await readCourseImage(runtime, {
      source_binding_id: "canvas:instructor",
      course_id: "42",
      source: { kind: "assignment", id: "301" },
      image_index: 1,
    });
    expect(outcome.ok).toBe(true);
    expect(readCalls).toEqual([{
      tool: "canvas_get_single_assignment",
      args: { course_id: "42", id: "301", _morrow: { source_binding_id: "canvas:instructor" } },
    }]);
    expect(ocrUrls).toEqual(["https://school.instructure.com/courses/42/files/45/preview"]);
  });
});

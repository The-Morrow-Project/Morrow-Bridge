import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { stableText } from "@morrow/canvas-api-catalog";
import { isJsonObject, sha256Text, type JsonObject } from "@morrow/contracts";
import { Parser } from "htmlparser2";
import * as z from "zod/v4";
import { canvasReadResult } from "./canvas-read.js";
import type { GatewayRuntime } from "./runtime.js";
import type { OutputPrivacyContext, OutputPrivacyDescriptor } from "@morrow/gateway-core";
import { maskImageWords } from "@morrow/gateway-core";

export const COURSE_IMAGE_READ_TOOL = "morrow_course_image_read";
export const COURSE_IMAGE_READ_SCHEMA = "morrow.course-image-read.v1";
/** The one sentence every out-of-scope image URL gets. */
export const COURSE_IMAGE_SCOPE_REFUSAL = "Morrow reads only images in course content you wrote.";
export const COURSE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

const id = z.string().regex(/^[1-9][0-9]{0,18}$/);
const sourceBinding = z.string().min(1).max(160);

const courseImageSource = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("page"), id: z.string().min(1).max(1000) }),
  z.strictObject({ kind: z.literal("assignment"), id }),
  z.strictObject({ kind: z.literal("discussion"), id }),
  z.strictObject({ kind: z.literal("classic_quiz_description"), id }),
  z.strictObject({ kind: z.literal("syllabus"), id }),
  z.strictObject({ kind: z.literal("classic_quiz_question"), id, quiz_id: id }),
  z.strictObject({ kind: z.literal("new_quiz_item"), id, quiz_id: id }),
]);

export const courseImageReadInputSchema = z.strictObject({
  source_binding_id: sourceBinding,
  course_id: id,
  source: courseImageSource,
  image_index: z.number().int().min(1).max(2 * 1024 * 1024),
});

export type CourseImageSource = z.infer<typeof courseImageSource>;
export type CourseImageReadInput = z.infer<typeof courseImageReadInputSchema>;

/** One real `<img>` in a saved body, with the same 1-based position the audit reports. */
export interface HtmlImage {
  readonly imageIndex: number;
  readonly src: string;
}

/**
 * Every real `<img>` in a saved body, in order, skipping `<template>`, `<svg>`,
 * and `<math>`, matching `canvasContentMissingAltEvidence`.
 */
export function extractHtmlImages(body: string): readonly HtmlImage[] {
  const images: HtmlImage[] = [];
  let imageIndex = 0;
  let templateDepth = 0;
  let foreignDepth = 0;
  const parser = new Parser({
    onopentag(name, attributes, isImplied) {
      const ignored = templateDepth > 0 || foreignDepth > 0;
      if (!isImplied && name === "img" && !ignored) {
        imageIndex += 1;
        const src = attributes.src;
        if (typeof src === "string" && src.length > 0) images.push({ imageIndex, src });
      }
      if (name === "template") templateDepth += 1;
      if (name === "svg" || name === "math") foreignDepth += 1;
    },
    onclosetag(name) {
      if (name === "template" && templateDepth > 0) templateDepth -= 1;
      if ((name === "svg" || name === "math") && foreignDepth > 0) foreignDepth -= 1;
    },
  }, { decodeEntities: true });
  parser.end(body);
  return images;
}

export type CourseImageUrlResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly status: "image_unavailable"; readonly message: string };

/**
 * The same-origin Canvas file URL gate. Only `/courses/:id/files/:file_id`,
 * `/files/:file_id`, and `/users/:id/files/:file_id` with an optional preview
 * or download suffix are read. SVG, submissions, conversations, and a
 * learner's own files are refused with the one sentence.
 */
export function validateCourseImageUrl(rawSrc: string, bindingOrigin: string): CourseImageUrlResult {
  const refuse = { ok: false as const, status: "image_unavailable" as const, message: COURSE_IMAGE_SCOPE_REFUSAL };
  let url: URL;
  let origin: URL;
  try {
    url = new URL(rawSrc, bindingOrigin);
    origin = new URL(bindingOrigin);
  } catch {
    return refuse;
  }
  if (url.protocol !== "https:" || origin.protocol !== "https:" || url.origin !== origin.origin
    || url.username || url.password) return refuse;
  if (/(?:^|\/)(?:submissions|conversations)(?:\/|$)/i.test(url.pathname)
    || /\/users\/self\/files(?:\/|$)/i.test(url.pathname) || /\.svg$/i.test(url.pathname)) return refuse;
  const allowed = /^\/(?:courses\/[1-9][0-9]{0,18}\/files\/[1-9][0-9]{0,18}(?:\/(?:preview|download))?|files\/[1-9][0-9]{0,18}(?:\/(?:preview|download))?|users\/[1-9][0-9]{0,18}\/files\/[1-9][0-9]{0,18}(?:\/(?:preview|download))?)$/i;
  return allowed.test(url.pathname) ? { ok: true, url: url.href } : refuse;
}

const COURSE_IMAGE_DESCRIPTOR: OutputPrivacyDescriptor = Object.freeze({
  allowedFields: [],
  fieldPolicy: "scrub-sensitive",
  dataClass: "course",
  maxRecords: 100,
  maxBytes: 8 * 1024 * 1024,
  freeText: "allow",
  learnerTokens: false,
  artifactInspection: "trusted-generated",
  aiClientAdmission: "allow",
});

export interface CourseImageReadOutcome {
  readonly ok: boolean;
  readonly status: string;
  readonly imageIndex: number;
  readonly imageRead: JsonObject;
  readonly result: JsonObject;
}

function failure(imageIndex: number, status: string, sentence: string): CourseImageReadOutcome {
  const imageRead = { ok: false, status };
  return {
    ok: false,
    status,
    imageIndex,
    imageRead,
    result: {
      isError: true,
      content: [{ type: "text", text: sentence }],
      structuredContent: {
        schema: COURSE_IMAGE_READ_SCHEMA,
        ok: false,
        status,
        image_index: imageIndex,
        image_read: imageRead,
      },
    },
  };
}

function bodyField(data: JsonObject, field: string): string {
  const value = data[field];
  if (typeof value !== "string") throw new Error("image_unavailable");
  return value;
}

async function readSourceBody(
  runtime: GatewayRuntime,
  input: CourseImageReadInput,
  signal: AbortSignal | undefined,
): Promise<string> {
  const source = input.source;
  let upstreamName: string;
  let readArguments: JsonObject;
  let field: string;
  switch (source.kind) {
    case "page":
      upstreamName = "canvas_show_page_courses";
      readArguments = { course_id: input.course_id, url_or_id: source.id };
      field = "body";
      break;
    case "assignment":
      upstreamName = "canvas_get_single_assignment";
      readArguments = { course_id: input.course_id, id: source.id };
      field = "description";
      break;
    case "discussion":
      upstreamName = "canvas_get_single_topic_courses";
      readArguments = { course_id: input.course_id, topic_id: source.id };
      field = "message";
      break;
    case "classic_quiz_description":
      upstreamName = "canvas_get_single_quiz";
      readArguments = { course_id: input.course_id, id: source.id };
      field = "description";
      break;
    case "syllabus":
      upstreamName = "canvas_get_single_course_courses";
      readArguments = { id: input.course_id, include: ["syllabus_body"] };
      field = "syllabus_body";
      break;
    case "classic_quiz_question":
      upstreamName = "canvas_get_single_quiz_question";
      readArguments = { course_id: input.course_id, quiz_id: source.quiz_id, id: source.id };
      field = "question_text";
      break;
    case "new_quiz_item":
      upstreamName = "canvas_get_quiz_item";
      readArguments = { course_id: input.course_id, assignment_id: source.quiz_id, item_id: source.id };
      field = "entry.item_body";
      break;
  }
  const tool = runtime.searchCatalog({ query: upstreamName, limit: 100 }).tools.filter((candidate) => {
    const descriptor = runtime.capabilityGet(candidate.publicName).descriptor;
    return candidate.upstreamName === upstreamName && candidate.annotations?.readOnlyHint === true
      && isJsonObject(descriptor) && isJsonObject(descriptor.route) && descriptor.route.backend === "canvas-connector";
  });
  if (tool.length !== 1) throw new Error("image_unavailable");
  const raw = await runtime.callSourceOwned(tool[0]!.publicName, {
    ...readArguments,
    _morrow: { source_binding_id: input.source_binding_id },
  }, { ...(signal ? { signal } : {}) });
  const read = canvasReadResult(runtime, raw);
  const data = read.data;
  if (!isJsonObject(data)) throw new Error("image_unavailable");
  if (field === "entry.item_body") {
    const entry = isJsonObject(data.entry) ? data.entry : null;
    return bodyField(entry ?? {}, "item_body");
  }
  return bodyField(data, field);
}

/**
 * Runs the second half of the pipeline once a body image is resolved: OCR,
 * mask, paint, record, and project. On any failure the handle is cleared and no
 * pixels are returned.
 */
export async function readCourseImageFromUrl(
  runtime: GatewayRuntime,
  input: {
    readonly sourceBindingId: string;
    readonly courseId: string;
    readonly source: CourseImageSource;
    readonly imageIndex: number;
    readonly url: string;
    readonly bindingOrigin: string;
    readonly context: OutputPrivacyContext;
    readonly signal?: AbortSignal;
  },
): Promise<CourseImageReadOutcome> {
  const imageIndex = input.imageIndex;
  const scope = validateCourseImageUrl(input.url, input.bindingOrigin);
  if (!scope.ok) return failure(imageIndex, "image_unavailable", COURSE_IMAGE_SCOPE_REFUSAL);

  let ocr;
  try {
    ocr = await runtime.callConnectorImageOcr({
      sourceBindingId: input.sourceBindingId,
      courseId: input.courseId,
      url: scope.url,
    }, input.signal);
  } catch {
    return failure(imageIndex, "image_unavailable", "Morrow could not read this course image, so no image was returned.");
  }
  if (!ocr.ok || typeof ocr.handle !== "string" || !Array.isArray(ocr.words)) {
    const ocrStatus = ocr.status === "image_unavailable"
      || ocr.status === "unsupported_image_type"
      || ocr.status === "image_too_large"
      ? "image_unavailable"
      : "image_withheld_ocr_unavailable";
    const ocrSentence = ocrStatus === "image_unavailable"
      ? "Morrow could not read this course image, so no image was returned."
      : "Morrow could not read text in this image, so no image was returned.";
    return failure(imageIndex, ocrStatus, ocrSentence);
  }

  let scrubbed = false;
  try {
    let maskIndexes: readonly number[];
    try {
      maskIndexes = maskImageWords(ocr.words, input.context);
    } catch (error) {
      if (error instanceof Error && error.message === "student_directory_unavailable") {
        return failure(imageIndex, "image_withheld_roster_unavailable", "Morrow could not verify the course roster, so no image was returned.");
      }
      throw error;
    }
    input.signal?.throwIfAborted();
    const scrub = await runtime.callConnectorImageScrub({
      handle: ocr.handle,
      mask_indexes: [...maskIndexes],
    }, input.signal);
    if (!scrub.ok || typeof scrub.image !== "string" || typeof scrub.digest !== "string") {
      return failure(imageIndex, "image_withheld", "Morrow could not scrub this image, so no image was returned.");
    }
    scrubbed = true;
    const bytes = Buffer.from(scrub.image, "base64");
    runtime.recordGeneratedArtifact(bytes);
    const receipt = {
      version: 1,
      masked_word_count: scrub.masked_word_count,
      ocr_status: scrub.ocr_status,
      digest: scrub.digest,
    };
    const imageRead = {
      ok: true,
      status: "scrubbed",
      width: scrub.width,
      height: scrub.height,
      masked_word_count: scrub.masked_word_count,
      ocr_status: scrub.ocr_status,
      digest: scrub.digest,
    };
    const raw: JsonObject = {
      content: [
        { type: "image", mimeType: "image/png", data: scrub.image, _meta: { "morrow/image-scrub": receipt } },
        { type: "text", text: `Morrow read image ${imageIndex} from course content you wrote. Student identifiers are masked; the image is the only copy this result carries.` },
      ],
      structuredContent: {
        schema: COURSE_IMAGE_READ_SCHEMA,
        ok: true,
        image_index: imageIndex,
        source: structuredClone(input.source),
        image_read: imageRead,
      },
    };
    const projected = runtime.projectCourseImageResult(raw, input.context, COURSE_IMAGE_DESCRIPTOR);
    if (!isJsonObject(projected) || projected.isError === true || isJsonObject(projected.structuredContent) && projected.structuredContent.ok === false) {
      return failure(imageIndex, "image_withheld", "Morrow could not return this image safely, so no image was returned.");
    }
    return { ok: true, status: "scrubbed", imageIndex, imageRead, result: projected as unknown as JsonObject };
  } catch (error) {
    if (error instanceof Error && error.message === "student_directory_unavailable") {
      return failure(imageIndex, "image_withheld_roster_unavailable", "Morrow could not verify the course roster, so no image was returned.");
    }
    return failure(imageIndex, "image_withheld", "Morrow could not scrub this image, so no image was returned.");
  } finally {
    // The OCR handle always goes away, whether the paint ran or this attempt
    // failed after the read. A failure to clear only shortens its own lifetime.
    if (!scrubbed) {
      try { await runtime.callConnectorImageScrub({ handle: ocr.handle, clear: true }, input.signal); } catch { /* The handle expires on its own. */ }
    }
  }
}

/**
 * Reads and scrubs the Nth real image directly from an already-read and hashed
 * body string, verifying `expectedSrcSha256` when supplied before running OCR.
 */
export async function readCourseImageFromBody(
  runtime: GatewayRuntime,
  input: {
    readonly sourceBindingId: string;
    readonly courseId: string;
    readonly source: CourseImageSource;
    readonly body: string;
    readonly imageIndex: number;
    readonly expectedSrcSha256?: string;
    readonly signal?: AbortSignal;
  },
): Promise<CourseImageReadOutcome> {
  const image = extractHtmlImages(input.body).find((candidate) => candidate.imageIndex === input.imageIndex);
  if (!image) return failure(input.imageIndex, "image_unavailable", "No image at that position was found in course content you wrote.");
  if (input.expectedSrcSha256 !== undefined && sha256Text(stableText(image.src)) !== input.expectedSrcSha256) {
    return failure(input.imageIndex, "image_withheld", "The selected image source changed before it could be read, so no image was returned.");
  }
  let context: OutputPrivacyContext;
  try {
    context = await runtime.loadCanvasCoursePrivacyContext(input.sourceBindingId, input.courseId, { ...(input.signal ? { signal: input.signal } : {}) });
  } catch {
    return failure(input.imageIndex, "image_withheld_roster_unavailable", "Morrow could not verify the course roster, so no image was returned.");
  }
  const bindingOrigin = context.learnerScope?.canvasOrigin;
  if (typeof bindingOrigin !== "string" || !bindingOrigin) {
    return failure(input.imageIndex, "image_withheld_roster_unavailable", "Morrow could not verify the course connection, so no image was returned.");
  }
  return await readCourseImageFromUrl(runtime, {
    sourceBindingId: input.sourceBindingId,
    courseId: input.courseId,
    source: input.source,
    imageIndex: input.imageIndex,
    url: image.src,
    bindingOrigin,
    context,
    signal: input.signal,
  });
}

/**
 * The full tool pipeline: read the exact body through the same readers the
 * image-alt planners use, extract the Nth real image, refuse an out-of-scope
 * URL, then OCR, mask, paint, record, and project.
 */
export async function readCourseImage(
  runtime: GatewayRuntime,
  inputValue: CourseImageReadInput,
  signal?: AbortSignal,
): Promise<CourseImageReadOutcome> {
  const input = courseImageReadInputSchema.parse(inputValue);
  let body: string;
  try {
    body = await readSourceBody(runtime, input, signal);
  } catch {
    return failure(input.image_index, "image_unavailable", "Morrow could not read the course content that holds this image, so no image was returned.");
  }
  return await readCourseImageFromBody(runtime, {
    sourceBindingId: input.source_binding_id,
    courseId: input.course_id,
    source: input.source,
    body,
    imageIndex: input.image_index,
    signal,
  });
}

function callToolResult(outcome: CourseImageReadOutcome): CallToolResult {
  return outcome.result as unknown as CallToolResult;
}

export function registerCourseImageTools(server: McpServer, runtime: GatewayRuntime): void {
  server.registerTool("morrow_course_image_read", {
    title: "Read one course image",
    description: "Read one image from course content you wrote, mask any student identifiers it shows, and return the scrubbed image so you can describe it or write alternative text. Refuses submissions, conversations, SVG, and any image outside course content you wrote. Never returns the image's text.",
    inputSchema: courseImageReadInputSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async (inputValue, context) => callToolResult(await readCourseImage(runtime, inputValue, context.mcpReq.signal)));
}

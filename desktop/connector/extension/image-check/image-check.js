/**
 * Offscreen OCR and paint for course-image reading.
 *
 * This module runs in the extension offscreen document, never in a manifest
 * sandbox page: a sandboxed page has an opaque origin and cannot construct the
 * vendored Tesseract worker (VENDOR-PROBE-REPORT section 7.1). It holds a
 * decoded, metadata-stripped image in a short-lived memory map keyed by a random
 * handle. OCR returns word text and boxes only; paint returns a scrubbed PNG.
 * No path or URL is ever a handle.
 */

export const IMAGE_OCR_MAX_BYTES = 20 * 1024 * 1024;
export const IMAGE_OCR_MAX_SIDE = 1024;
export const IMAGE_HANDLE_TTL_MS = 2 * 60_000;
export const IMAGE_OCR_SCHEMA = "morrow.image-ocr.v1";
export const IMAGE_SCRUB_SCHEMA = "morrow.image-scrub.v1";

const PNG_MAGIC = Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** handle -> decoded PNG bytes, dimensions, words, and expiry. Never a path or URL. */
const imageHandles = new Map();

function asBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

function startsWith(bytes, prefix) {
  if (bytes.byteLength < prefix.length) return false;
  for (let index = 0; index < prefix.length; index += 1) {
    if (bytes[index] !== prefix[index]) return false;
  }
  return true;
}

/**
 * The mime type of the exact supported image bytes, or null. Only PNG, JPEG,
 * WebP, and GIF are supported. SVG is text and takes the HTML path, so it is
 * refused here along with every other unrecognized payload.
 */
export function imageMimeType(value) {
  const bytes = asBytes(value);
  if (!bytes || bytes.byteLength < 8 || bytes.byteLength > IMAGE_OCR_MAX_BYTES) return null;
  if (startsWith(bytes, PNG_MAGIC)) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return "image/gif";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return null;
}

/** True when the bytes are one supported raster image within the byte bound. */
export function isSupportedImageBytes(value) {
  return imageMimeType(value) !== null;
}

function pruneExpired(now = Date.now()) {
  for (const [handle, entry] of imageHandles) {
    if (entry.expiresAt <= now) imageHandles.delete(handle);
  }
}

/** The downscaled dimensions with the longest side at most 1024 px. */
function downscaledSize(width, height) {
  const longest = Math.max(width, height);
  if (longest <= IMAGE_OCR_MAX_SIDE) return { width, height };
  const scale = IMAGE_OCR_MAX_SIDE / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function tesseractPaths(options) {
  const Tesseract = options.Tesseract ?? globalThis.Tesseract;
  const base = options.baseUrl
    ?? (typeof chrome !== "undefined" && chrome.runtime?.getURL ? chrome.runtime.getURL("") : "");
  const prefix = base && !base.endsWith("/") ? `${base}/` : base;
  return {
    Tesseract,
    workerPath: options.workerPath ?? `${prefix}vendor/tesseract/worker.min.js`,
    corePath: options.corePath ?? `${prefix}vendor/tesseract/tesseract-core-simd-lstm.js`,
    langPath: options.langPath ?? `${prefix}vendor/tesseract`,
  };
}

/** Flattens Tesseract's block tree into words in reading order, joined by single spaces. */
export function extractWordsFromBlocks(blocks) {
  const words = [];
  if (!Array.isArray(blocks)) return words;
  let cursor = 0;
  for (const block of blocks) {
    const paragraphs = Array.isArray(block?.paragraphs) ? block.paragraphs : [];
    for (const paragraph of paragraphs) {
      const lines = Array.isArray(paragraph?.lines) ? paragraph.lines : [];
      for (const line of lines) {
        const lineWords = Array.isArray(line?.words) ? line.words : [];
        for (const word of lineWords) {
          const text = typeof word?.text === "string" ? word.text : "";
          if (!text) continue;
          if (cursor > 0) cursor += 1;
          const start = cursor;
          cursor += text.length;
          const end = cursor;
          const box = word?.bbox;
          const left = Number.isFinite(box?.x0) ? box.x0 : 0;
          const top = Number.isFinite(box?.y0) ? box.y0 : 0;
          const right = Number.isFinite(box?.x1) ? box.x1 : left;
          const bottom = Number.isFinite(box?.y1) ? box.y1 : top;
          words.push({ text, start, end, box: [left, top, Math.max(0, right - left), Math.max(0, bottom - top)] });
        }
      }
    }
  }
  return words;
}

async function recognizeWords(pngBytes, options) {
  const { Tesseract, workerPath, corePath, langPath } = tesseractPaths(options);
  if (!Tesseract || typeof Tesseract.createWorker !== "function") return null;
  let worker;
  try {
    worker = await Tesseract.createWorker("eng", 1, {
      workerPath,
      corePath,
      langPath,
      gzip: true,
      workerBlobURL: false,
    });
    const result = await worker.recognize(
      new Blob([pngBytes], { type: "image/png" }),
      {},
      { text: true, blocks: true },
    );
    return extractWordsFromBlocks(result?.data?.blocks);
  } catch {
    return null;
  } finally {
    try { await worker?.terminate?.(); } catch { /* The worker already stopped. */ }
  }
}

/**
 * Decodes, strips metadata by re-encoding to PNG, and OCRs one image. The
 * decoded PNG stays in memory behind a random handle. On any failure no handle
 * survives and no pixels are returned.
 */
export async function processImageOcr(value, options = {}) {
  pruneExpired();
  const bytes = asBytes(value);
  const mimeType = imageMimeType(bytes);
  if (!mimeType) return { ok: false, status: "unsupported_image_type" };
  let bitmap;
  try {
    bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType }));
  } catch {
    return { ok: false, status: "image_unavailable" };
  }
  try {
    const { width, height } = downscaledSize(bitmap.width, bitmap.height);
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) return { ok: false, status: "image_unavailable" };
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    const pngBytes = new Uint8Array(await blob.arrayBuffer());
    const words = await recognizeWords(pngBytes, options);
    if (words === null) return { ok: false, status: "image_withheld_ocr_unavailable" };
    const handle = crypto.randomUUID();
    imageHandles.set(handle, { bytes: pngBytes, width, height, words, expiresAt: Date.now() + IMAGE_HANDLE_TTL_MS });
    return {
      ok: true,
      handle,
      words,
      width,
      height,
      ocr_status: words.length > 0 ? "text_found" : "no_text",
    };
  } catch {
    return { ok: false, status: "image_withheld" };
  } finally {
    try { bitmap?.close?.(); } catch { /* Nothing to release. */ }
  }
}

/**
 * The 1 px expanded paint box `[x, y, width, height]` clamped to the canvas.
 * Matching `expandMaskBox` in the Blueprint, a full rectangle covers the word.
 */
export function expandMaskBox(box, canvasWidth, canvasHeight) {
  const left = Array.isArray(box) ? Number(box[0]) || 0 : 0;
  const top = Array.isArray(box) ? Number(box[1]) || 0 : 0;
  const width = Array.isArray(box) ? Number(box[2]) || 0 : 0;
  const height = Array.isArray(box) ? Number(box[3]) || 0 : 0;
  const x = Math.max(0, Math.min(canvasWidth, Math.floor(left) - 1));
  const y = Math.max(0, Math.min(canvasHeight, Math.floor(top) - 1));
  const right = Math.max(0, Math.min(canvasWidth, Math.ceil(left + width) + 1));
  const bottom = Math.max(0, Math.min(canvasHeight, Math.ceil(top + height) + 1));
  return [x, y, Math.max(0, right - x), Math.max(0, bottom - y)];
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function base64FromBytes(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

/**
 * Paints every masked word box in opaque black, re-encodes PNG, and returns the
 * scrubbed bytes with a digest. The handle is deleted in `finally`, whether
 * painting succeeds or not, and the words never come back.
 */
export async function paintImageMask(handle, maskIndexes) {
  pruneExpired();
  const entry = imageHandles.get(handle);
  if (!entry) return { ok: false, status: "image_withheld" };
  try {
    const bitmap = await createImageBitmap(new Blob([entry.bytes], { type: "image/png" }));
    try {
      const canvas = new OffscreenCanvas(entry.width, entry.height);
      const context = canvas.getContext("2d");
      if (!context) return { ok: false, status: "image_withheld" };
      context.drawImage(bitmap, 0, 0);
      context.fillStyle = "#000000";
      const indexes = Array.isArray(maskIndexes) ? maskIndexes : [];
      let masked = 0;
      const seen = new Set();
      for (const index of indexes) {
        if (!Number.isInteger(index) || index < 0 || index >= entry.words.length || seen.has(index)) continue;
        seen.add(index);
        const [x, y, width, height] = expandMaskBox(entry.words[index].box, entry.width, entry.height);
        if (width <= 0 || height <= 0) continue;
        context.fillRect(x, y, width, height);
        masked += 1;
      }
      const blob = await canvas.convertToBlob({ type: "image/png" });
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return {
        ok: true,
        image: base64FromBytes(bytes),
        width: entry.width,
        height: entry.height,
        masked_word_count: masked,
        ocr_status: entry.words.length > 0 ? "text_found" : "no_text",
        digest: await sha256Hex(bytes),
      };
    } finally {
      try { bitmap.close?.(); } catch { /* Nothing to release. */ }
    }
  } catch {
    return { ok: false, status: "image_withheld" };
  } finally {
    imageHandles.delete(handle);
  }
}

/** Forgets one handle. A clear, a scrub, a failure, or an offscreen close all call this. */
export function clearImageHandle(handle) {
  return imageHandles.delete(handle);
}

/** Whether any decoded image is still held, so the offscreen document can close when idle. */
export function hasActiveImageHandles() {
  pruneExpired();
  return imageHandles.size > 0;
}
